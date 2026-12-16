import Fastify, { type FastifyReply, type FastifyRequest } from 'fastify';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { DB } from './db.js';
import {
  ALL_PERMISSIONS, AuthError, DEFAULT_ROLES, PERMISSIONS, PIN_RE, approveWithPin, audit, checkPin, createSession,
  endSession, endUserSessions, hashPin, resolveSession, verifyAuditChain, type AuthUser, type Permission,
} from './security.js';
import { Syncer, parseLinkCode } from './sync.js';
import { kitchenTicket, receipt, zTicket, type Shop, type ZTotals } from './tickets.js';

declare module 'fastify' {
  interface FastifyRequest { user: AuthUser; token: string }
  interface FastifyInstance { syncer: Syncer }
}

const now = () => new Date().toISOString();
const money = z.number().int().min(0).max(100_000_000); // millimes
const pin = z.string().regex(PIN_RE, 'Le code doit faire 4 à 8 chiffres');
const approval = z.object({ approverId: z.number().int(), pin: z.string() }).optional();

class HttpError extends Error {
  constructor(public status: number, message: string) { super(message); }
}
const fail = (status: number, msg: string): never => { throw new HttpError(status, msg); };

export function buildApp(db: DB, opts: { logger?: boolean; fetchImpl?: typeof fetch } = {}) {
  const app = Fastify({ logger: opts.logger ?? false, bodyLimit: 256 * 1024 });
  const syncer = new Syncer(db, () => liveSnapshot(), opts.fetchImpl);
  app.decorate('syncer', syncer);

  // ---------- helpers ----------
  const setting = (k: string, d = '') => (db.prepare('SELECT value FROM settings WHERE key = ?').get(k) as { value: string } | undefined)?.value ?? d;
  const shop = (): Shop => ({
    name: setting('cafe.nom', 'Mon Café'), address: setting('cafe.adresse'), phone: setting('cafe.tel'),
    taxId: setting('cafe.mf'), footer: setting('ticket.pied', 'Merci de votre visite !'),
  });
  const stampAmount = () => Number(setting('ticket.timbre', '0')) || 0;

  const currentShift = () =>
    db.prepare('SELECT * FROM shifts WHERE closed_at IS NULL ORDER BY id DESC LIMIT 1').get() as any | undefined;

  const has = (u: AuthUser, p: Permission) => u.permissions.has(p);
  const need = (u: AuthUser, p: Permission) => { if (!has(u, p)) fail(403, `Accès refusé : ${PERMISSIONS[p]}`); };

  /** Allows the action if the user has the permission, or a manager approved it with their PIN. Returns approver id. */
  const needOrApproval = (u: AuthUser, p: Permission, a?: { approverId: number; pin: string }): number | null => {
    if (has(u, p)) return null;
    if (!a) fail(403, `APPROBATION_REQUISE:${p}`);
    return approveWithPin(db, a!.approverId, a!.pin, p).id;
  };

  const parse = <T>(schema: z.ZodType<T>, data: unknown): T => {
    const r = schema.safeParse(data ?? {});
    if (!r.success) fail(400, r.error.issues.map((i) => i.message).join(', '));
    return r.data as T;
  };

  const getOrder = (id: number, u: AuthUser) => {
    const o = db.prepare('SELECT * FROM orders WHERE id = ?').get(id) as any;
    if (!o) fail(404, 'Commande introuvable');
    if (o.waiter_id !== u.id && !has(u, 'commandes.toutes')) fail(403, 'Cette commande appartient à un autre serveur');
    return o;
  };
  const openOrder = (id: number, u: AuthUser) => {
    const o = getOrder(id, u);
    if (o.status !== 'ouverte') fail(409, 'Commande déjà clôturée');
    return o;
  };

  const orderTotals = (orderId: number) => {
    const o = db.prepare('SELECT discount FROM orders WHERE id = ?').get(orderId) as { discount: number };
    const sub = (db.prepare('SELECT COALESCE(SUM(qty*unit_price),0) s FROM order_lines WHERE order_id = ? AND cancelled_at IS NULL').get(orderId) as any).s as number;
    const paid = (db.prepare('SELECT COALESCE(SUM(amount),0) s FROM payments WHERE order_id = ?').get(orderId) as any).s as number;
    const stamp = sub > 0 ? stampAmount() : 0;
    const total = Math.max(0, sub - o.discount) + stamp;
    return { subtotal: sub, discount: o.discount, stamp, total, paid, remaining: total - paid };
  };

  const orderView = (id: number) => {
    const o = db.prepare(
      `SELECT o.*, t.name AS table_name, u.name AS waiter_name FROM orders o
       LEFT JOIN dining_tables t ON t.id = o.table_id JOIN users u ON u.id = o.waiter_id WHERE o.id = ?`,
    ).get(id) as any;
    const lines = db.prepare('SELECT * FROM order_lines WHERE order_id = ? ORDER BY id').all(id);
    const payments = db.prepare('SELECT method, amount, created_at FROM payments WHERE order_id = ? ORDER BY id').all(id);
    return { ...o, lines, payments, totals: orderTotals(id) };
  };

  const ticketData = (id: number) => {
    const o = orderView(id);
    return {
      o,
      lines: (o.lines as any[]).filter((l) => !l.cancelled_at).map((l) => ({ name: l.name, qty: l.qty, unit_price: l.unit_price, vat_rate: l.vat_rate })),
    };
  };

  // ---------- auth hook ----------
  const PUBLIC = new Set(['/api/setup/status', '/api/setup', '/api/login', '/api/users/public', '/api/health']);
  app.addHook('preHandler', async (req: FastifyRequest) => {
    const path = req.url.split('?')[0];
    if (!path.startsWith('/api/') || PUBLIC.has(path)) return;
    const h = req.headers.authorization;
    const token = h?.startsWith('Bearer ') ? h.slice(7) : undefined;
    req.user = resolveSession(db, token);
    req.token = token!;
  });

  app.setErrorHandler((err: any, _req, reply: FastifyReply) => {
    if (err instanceof HttpError || err instanceof AuthError) return reply.status(err.status).send({ error: err.message });
    if (err.validation) return reply.status(400).send({ error: err.message });
    if (String(err.message).includes('Z déjà clôturé') || String(err.message).includes('lecture seule'))
      return reply.status(409).send({ error: err.message });
    app.log.error(err);
    return reply.status(500).send({ error: 'Erreur interne' });
  });

  // ---------- setup & login ----------
  app.get('/api/health', async () => ({ ok: true }));

  app.get('/api/setup/status', async () => ({
    needsSetup: (db.prepare('SELECT COUNT(*) n FROM users').get() as any).n === 0,
    cafe: setting('cafe.nom', ''),
  }));

  app.post('/api/setup', async (req) => {
    const b = parse(z.object({ cafeName: z.string().trim().min(1).max(80), adminName: z.string().trim().min(1).max(40), pin, demo: z.boolean().optional() }), req.body);
    const tx = db.transaction(() => {
      if ((db.prepare('SELECT COUNT(*) n FROM users').get() as any).n > 0) fail(409, 'Déjà configuré');
      const insRole = db.prepare('INSERT INTO roles (code, name, permissions, builtin) VALUES (?, ?, ?, 1)');
      for (const r of DEFAULT_ROLES) insRole.run(r.code, r.name, JSON.stringify(r.permissions));
      const adminRole = (db.prepare("SELECT id FROM roles WHERE code = 'admin'").get() as any).id;
      const id = db.prepare('INSERT INTO users (name, role_id, pin_hash) VALUES (?, ?, ?)').run(b.adminName, adminRole, hashPin(b.pin)).lastInsertRowid;
      const set = db.prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)');
      set.run('cafe.nom', b.cafeName);
      set.run('ticket.pied', 'Merci de votre visite !');
      set.run('ticket.timbre', '0');
      if (b.demo) seedDemo(db);
      audit(db, { userId: Number(id), action: 'installation', details: { cafe: b.cafeName } });
    });
    tx();
    return { ok: true };
  });

  app.get('/api/users/public', async () =>
    db.prepare('SELECT u.id, u.name, r.name AS role FROM users u JOIN roles r ON r.id = u.role_id WHERE u.active = 1 ORDER BY r.id, u.name').all());

  app.post('/api/login', async (req) => {
    const b = parse(z.object({ userId: z.number().int(), pin: z.string().max(8) }), req.body);
    const u = checkPin(db, b.userId, b.pin);
    audit(db, { userId: u.id, action: 'connexion' });
    return { token: createSession(db, u.id), user: me(u) };
  });

  const me = (u: AuthUser) => ({ id: u.id, name: u.name, role: u.role, roleName: u.roleName, permissions: [...u.permissions] });

  app.post('/api/logout', async (req) => { endSession(db, req.token); return { ok: true }; });
  app.get('/api/me', async (req) => ({ user: me(req.user), shift: currentShift() ?? null, cafe: setting('cafe.nom') }));

  // ---------- menu & tables (read) ----------
  app.get('/api/menu', async () => ({
    categories: db.prepare('SELECT * FROM categories WHERE active = 1 ORDER BY sort, name').all(),
    products: db.prepare('SELECT p.* FROM products p JOIN categories c ON c.id = p.category_id WHERE p.active = 1 AND c.active = 1 ORDER BY p.sort, p.name').all(),
  }));

  app.get('/api/tables', async (req) => {
    const tables = db.prepare('SELECT * FROM dining_tables WHERE active = 1 ORDER BY zone, sort, name').all() as any[];
    const open = db.prepare(
      `SELECT o.id, o.table_id, o.number, o.kind, o.waiter_id, o.created_at, u.name AS waiter_name FROM orders o JOIN users u ON u.id = o.waiter_id
       WHERE o.status = 'ouverte' ORDER BY o.id`,
    ).all() as any[];
    const mine = (o: any) => o.waiter_id === req.user.id || has(req.user, 'commandes.toutes');
    const withTotals = open.map((o) => ({ ...o, total: orderTotals(o.id).total, mine: mine(o) }));
    return {
      tables: tables.map((t) => ({ ...t, order: withTotals.find((o) => o.table_id === t.id) ?? null })),
      takeaway: withTotals.filter((o) => o.kind === 'emporter' && mine(o)),
    };
  });

  // ---------- orders ----------
  app.post('/api/orders', async (req) => {
    need(req.user, 'commandes.prendre');
    const b = parse(z.object({ tableId: z.number().int().nullable() }), req.body);
    const shift = currentShift() ?? fail(409, 'La caisse est fermée. Ouvrez la caisse d’abord.');
    return db.transaction(() => {
      if (b.tableId != null) {
        const t = db.prepare('SELECT id FROM dining_tables WHERE id = ? AND active = 1').get(b.tableId) ?? fail(404, 'Table introuvable');
        const existing = db.prepare("SELECT id FROM orders WHERE table_id = ? AND status = 'ouverte'").get(b.tableId) as any;
        if (existing) { getOrder(existing.id, req.user); return orderView(existing.id); }
        void t;
      }
      const number = ((db.prepare('SELECT MAX(number) n FROM orders WHERE shift_id = ?').get(shift.id) as any).n ?? 0) + 1;
      const id = Number(db.prepare(
        'INSERT INTO orders (uuid, number, shift_id, table_id, kind, waiter_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
      ).run(randomUUID(), number, shift.id, b.tableId, b.tableId == null ? 'emporter' : 'sur_place', req.user.id, now()).lastInsertRowid);
      return orderView(id);
    })();
  });

  app.get('/api/orders/:id', async (req: any) => { getOrder(Number(req.params.id), req.user); return orderView(Number(req.params.id)); });

  app.post('/api/orders/:id/lines', async (req: any) => {
    need(req.user, 'commandes.prendre');
    const o = openOrder(Number(req.params.id), req.user);
    const b = parse(z.object({ productId: z.number().int(), qty: z.number().int().min(1).max(99).default(1), note: z.string().trim().max(120).optional() }), req.body);
    const p = db.prepare(
      'SELECT p.*, c.station FROM products p JOIN categories c ON c.id = p.category_id WHERE p.id = ? AND p.active = 1',
    ).get(b.productId) as any ?? fail(404, 'Article introuvable');
    // Merge with an identical unsent line so the ticket stays short.
    const same = db.prepare(
      'SELECT id FROM order_lines WHERE order_id = ? AND product_id = ? AND sent_at IS NULL AND cancelled_at IS NULL AND COALESCE(note,\'\') = ?',
    ).get(o.id, p.id, b.note ?? '') as any;
    if (same) db.prepare('UPDATE order_lines SET qty = qty + ? WHERE id = ?').run(b.qty, same.id);
    else db.prepare(
      `INSERT INTO order_lines (order_id, product_id, name, station, unit_price, vat_rate, qty, note, created_by, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(o.id, p.id, p.name, p.station, p.price, p.vat_rate, b.qty, b.note || null, req.user.id, now());
    return orderView(o.id);
  });

  // Unsent lines can be changed freely: nothing has left the counter yet.
  app.patch('/api/orders/:id/lines/:lineId', async (req: any) => {
    const o = openOrder(Number(req.params.id), req.user);
    const b = parse(z.object({ qty: z.number().int().min(0).max(99).optional(), note: z.string().trim().max(120).nullable().optional() }), req.body);
    const l = db.prepare('SELECT * FROM order_lines WHERE id = ? AND order_id = ?').get(Number(req.params.lineId), o.id) as any ?? fail(404, 'Ligne introuvable');
    if (l.sent_at || l.cancelled_at) fail(409, 'Article déjà envoyé : utilisez « Annuler »');
    if (b.qty === 0) db.prepare('DELETE FROM order_lines WHERE id = ?').run(l.id);
    else db.prepare('UPDATE order_lines SET qty = COALESCE(?, qty), note = CASE WHEN ? THEN ? ELSE note END WHERE id = ?')
      .run(b.qty ?? null, b.note !== undefined ? 1 : 0, b.note || null, l.id);
    return orderView(o.id);
  });

  // Sent lines: cancellation needs the permission or a manager's PIN, and a reason.
  app.post('/api/orders/:id/lines/:lineId/cancel', async (req: any) => {
    const o = openOrder(Number(req.params.id), req.user);
    const b = parse(z.object({ reason: z.string().trim().min(2, 'Motif obligatoire').max(120), approval }), req.body);
    const l = db.prepare('SELECT * FROM order_lines WHERE id = ? AND order_id = ?').get(Number(req.params.lineId), o.id) as any ?? fail(404, 'Ligne introuvable');
    if (l.cancelled_at) fail(409, 'Déjà annulé');
    const approver = needOrApproval(req.user, 'commandes.annuler_ligne', b.approval);
    db.prepare('UPDATE order_lines SET cancelled_at = ?, cancelled_by = ?, cancel_reason = ? WHERE id = ?').run(now(), approver ?? req.user.id, b.reason, l.id);
    audit(db, { userId: req.user.id, authorizedBy: approver, action: 'article.annule', details: { commande: o.number, article: l.name, qte: l.qty, montant: l.qty * l.unit_price, motif: b.reason } });
    const t = db.prepare('SELECT name FROM dining_tables WHERE id = ?').get(o.table_id) as any;
    const tickets = l.sent_at && l.station !== 'aucun'
      ? [{ station: l.station, html: kitchenTicket({ station: l.station, number: o.number, table: t?.name, waiter: req.user.name, at: now(), lines: [l], cancelled: true }) }]
      : [];
    return { order: orderView(o.id), tickets };
  });

  app.post('/api/orders/:id/send', async (req: any) => {
    need(req.user, 'commandes.prendre');
    const o = openOrder(Number(req.params.id), req.user);
    const lines = db.prepare('SELECT * FROM order_lines WHERE order_id = ? AND sent_at IS NULL AND cancelled_at IS NULL ORDER BY id').all(o.id) as any[];
    if (!lines.length) return { order: orderView(o.id), tickets: [] };
    const at = now();
    db.prepare('UPDATE order_lines SET sent_at = ? WHERE order_id = ? AND sent_at IS NULL AND cancelled_at IS NULL').run(at, o.id);
    const t = db.prepare('SELECT name FROM dining_tables WHERE id = ?').get(o.table_id) as any;
    const tickets: { station: string; html: string }[] = [];
    for (const station of ['bar', 'cuisine']) {
      const ls = lines.filter((l) => l.station === station);
      if (ls.length) tickets.push({ station, html: kitchenTicket({ station, number: o.number, table: t?.name, waiter: req.user.name, at, lines: ls }) });
    }
    return { order: orderView(o.id), tickets };
  });

  app.post('/api/orders/:id/discount', async (req: any) => {
    const o = openOrder(Number(req.params.id), req.user);
    const b = parse(z.object({ amount: money.optional(), percent: z.number().min(0).max(100).optional(), reason: z.string().trim().min(2, 'Motif obligatoire').max(120), approval }), req.body);
    const approver = needOrApproval(req.user, 'commandes.remise', b.approval);
    const { subtotal } = orderTotals(o.id);
    const amount = Math.min(subtotal, b.percent != null ? Math.round((subtotal * b.percent) / 100) : b.amount ?? 0);
    db.prepare('UPDATE orders SET discount = ?, discount_reason = ? WHERE id = ?').run(amount, b.reason, o.id);
    audit(db, { userId: req.user.id, authorizedBy: approver, action: 'remise', details: { commande: o.number, montant: amount, motif: b.reason } });
    return orderView(o.id);
  });

  app.post('/api/orders/:id/transfer', async (req: any) => {
    need(req.user, 'commandes.transferer');
    const o = openOrder(Number(req.params.id), req.user);
    const b = parse(z.object({ tableId: z.number().int(), waiterId: z.number().int().optional() }), req.body);
    db.prepare('SELECT id FROM dining_tables WHERE id = ? AND active = 1').get(b.tableId) ?? fail(404, 'Table introuvable');
    const target = db.prepare("SELECT id FROM orders WHERE table_id = ? AND status = 'ouverte' AND id != ?").get(b.tableId, o.id) as any;
    db.transaction(() => {
      if (target) {
        // Merge into the order already on the target table.
        if (orderTotals(o.id).paid > 0) fail(409, 'Impossible de fusionner une commande déjà partiellement payée');
        db.prepare('UPDATE order_lines SET order_id = ? WHERE order_id = ?').run(target.id, o.id);
        db.prepare("UPDATE orders SET status = 'annulee', closed_at = ?, discount_reason = 'fusionnée' WHERE id = ?").run(now(), o.id);
      } else {
        db.prepare("UPDATE orders SET table_id = ?, kind = 'sur_place' WHERE id = ?").run(b.tableId, o.id);
      }
      if (b.waiterId) db.prepare('UPDATE orders SET waiter_id = ? WHERE id = ?').run(b.waiterId, target?.id ?? o.id);
    })();
    audit(db, { userId: req.user.id, action: target ? 'table.fusion' : 'table.transfert', details: { commande: o.number, table: b.tableId } });
    return orderView(target?.id ?? o.id);
  });

  app.get('/api/orders/:id/bill', async (req: any, reply) => {
    getOrder(Number(req.params.id), req.user);
    const { o, lines } = ticketData(Number(req.params.id));
    reply.type('text/html');
    return receipt({ shop: shop(), title: 'Addition', number: o.number, table: o.table_name, waiter: o.waiter_name, at: now(), lines, discount: o.discount, stamp: o.totals.stamp });
  });

  app.post('/api/orders/:id/pay', async (req: any) => {
    need(req.user, 'paiements.encaisser');
    const shift = currentShift() ?? fail(409, 'La caisse est fermée');
    const o = openOrder(Number(req.params.id), req.user);
    const b = parse(z.object({
      payments: z.array(z.object({ method: z.enum(['especes', 'carte', 'ardoise']), amount: money.min(1), customerId: z.number().int().optional() })).min(1).max(5),
      tendered: money.optional(),
    }), req.body);
    const result = db.transaction(() => {
      const t = orderTotals(o.id);
      if (t.subtotal === 0) fail(409, 'Commande vide');
      const sum = b.payments.reduce((s, p) => s + p.amount, 0);
      if (sum > t.remaining) fail(400, 'Montant supérieur au reste à payer');
      for (const p of b.payments) {
        if (p.method === 'ardoise') {
          if (!p.customerId) fail(400, 'Choisissez le client pour l’ardoise');
          db.prepare('SELECT id FROM customers WHERE id = ? AND active = 1').get(p.customerId) ?? fail(404, 'Client introuvable');
        }
        db.prepare('INSERT INTO payments (uuid, order_id, shift_id, method, amount, customer_id, user_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
          .run(randomUUID(), o.id, shift.id, p.method, p.amount, p.method === 'ardoise' ? p.customerId : null, req.user.id, now());
      }
      const done = sum === t.remaining;
      if (done) db.prepare("UPDATE orders SET status = 'payee', closed_at = ? WHERE id = ?").run(now(), o.id);
      return done;
    })();
    if (result) syncer.kick();
    const cash = b.payments.filter((p) => p.method === 'especes').reduce((s, p) => s + p.amount, 0);
    const change = b.tendered && b.tendered > cash ? b.tendered - cash : 0;
    const { o: ov, lines } = ticketData(o.id);
    return {
      order: ov, paid: result, change,
      receipt: result ? receipt({ shop: shop(), title: 'Ticket', number: ov.number, table: ov.table_name, waiter: ov.waiter_name, at: now(), lines, discount: ov.discount, stamp: ov.totals.stamp, payments: ov.payments, tendered: b.tendered, change }) : null,
    };
  });

  app.post('/api/orders/:id/cancel', async (req: any) => {
    const o = openOrder(Number(req.params.id), req.user);
    const b = parse(z.object({ reason: z.string().trim().min(2, 'Motif obligatoire').max(120), approval }), req.body);
    if (orderTotals(o.id).paid > 0) fail(409, 'Commande partiellement payée : impossible d’annuler');
    const sent = (db.prepare('SELECT COUNT(*) n FROM order_lines WHERE order_id = ? AND sent_at IS NOT NULL AND cancelled_at IS NULL').get(o.id) as any).n;
    const approver = sent ? needOrApproval(req.user, 'commandes.annuler_ligne', b.approval) : null;
    db.transaction(() => {
      db.prepare('UPDATE order_lines SET cancelled_at = ?, cancelled_by = ?, cancel_reason = ? WHERE order_id = ? AND cancelled_at IS NULL').run(now(), approver ?? req.user.id, b.reason, o.id);
      db.prepare("UPDATE orders SET status = 'annulee', closed_at = ? WHERE id = ?").run(now(), o.id);
    })();
    audit(db, { userId: req.user.id, authorizedBy: approver, action: 'commande.annulee', details: { commande: o.number, motif: b.reason } });
    return { ok: true };
  });

  // ---------- shifts (caisse) ----------
  const computeTotals = (shiftId: number): ZTotals => {
    const s = db.prepare('SELECT s.*, a.name AS opened_name, c.name AS closed_name FROM shifts s JOIN users a ON a.id = s.opened_by LEFT JOIN users c ON c.id = s.closed_by WHERE s.id = ?').get(shiftId) as any;
    const paidOrders = db.prepare("SELECT id, discount FROM orders WHERE shift_id = ? AND status = 'payee'").all(shiftId) as any[];
    let gross = 0, discounts = 0, stamps = 0;
    const vat = new Map<number, number>();
    for (const o of paidOrders) {
      const t = orderTotals(o.id);
      gross += t.subtotal; discounts += t.discount; stamps += t.stamp;
      const lines = db.prepare('SELECT vat_rate, qty*unit_price v FROM order_lines WHERE order_id = ? AND cancelled_at IS NULL').all(o.id) as any[];
      for (const l of lines) vat.set(l.vat_rate, (vat.get(l.vat_rate) ?? 0) + (t.subtotal ? l.v - (t.discount * l.v) / t.subtotal : 0));
    }
    const m = (method: string) => (db.prepare('SELECT COALESCE(SUM(amount),0) s FROM payments WHERE shift_id = ? AND method = ?').get(shiftId, method) as any).s as number;
    const settlements = (db.prepare('SELECT COALESCE(SUM(amount),0) s FROM customer_settlements WHERE shift_id = ?').get(shiftId) as any).s as number;
    const settlementsCash = (db.prepare("SELECT COALESCE(SUM(amount),0) s FROM customer_settlements WHERE shift_id = ? AND method = 'especes'").get(shiftId) as any).s as number;
    const cancelled = db.prepare(
      'SELECT COUNT(*) n, COALESCE(SUM(l.qty*l.unit_price),0) v FROM order_lines l JOIN orders o ON o.id = l.order_id WHERE o.shift_id = ? AND l.cancelled_at IS NOT NULL AND l.sent_at IS NOT NULL',
    ).get(shiftId) as any;
    const cancelledOrders = (db.prepare("SELECT COUNT(*) n FROM orders WHERE shift_id = ? AND status = 'annulee' AND COALESCE(discount_reason,'') != 'fusionnée'").get(shiftId) as any).n;
    const byWaiter = db.prepare(
      `SELECT u.name, COALESCE(SUM(p.amount),0) total FROM payments p JOIN orders o ON o.id = p.order_id JOIN users u ON u.id = o.waiter_id
       WHERE p.shift_id = ? GROUP BY u.id ORDER BY total DESC`,
    ).all(shiftId) as any[];
    const especes = m('especes');
    return {
      zNumber: s.z_number, openedAt: s.opened_at, openedBy: s.opened_name, closedAt: s.closed_at, closedBy: s.closed_name,
      orders: paidOrders.length, gross, discounts, stamps, net: gross - discounts + stamps,
      byMethod: { especes, carte: m('carte'), ardoise: m('ardoise') }, settlements, settlementsCash,
      openingCash: s.opening_cash, expectedCash: s.opening_cash + especes + settlementsCash, countedCash: s.counted_cash,
      cancelledLines: cancelled.n, cancelledValue: cancelled.v, cancelledOrders, byWaiter,
      vat: [...vat].map(([rate, ttc]) => { const t = Math.round(ttc); const ht = Math.round(t / (1 + rate / 100)); return { rate, ht, tva: t - ht }; }),
    };
  };

  app.get('/api/shift/current', async (req) => {
    const s = currentShift();
    if (!s) return { shift: null };
    // Only people who run the caisse see the running cash figures.
    return { shift: s, totals: has(req.user, 'caisse.session') ? computeTotals(s.id) : null };
  });

  app.post('/api/shift/open', async (req) => {
    need(req.user, 'caisse.session');
    const b = parse(z.object({ openingCash: money }), req.body);
    if (currentShift()) fail(409, 'La caisse est déjà ouverte');
    const id = db.prepare('INSERT INTO shifts (uuid, opened_by, opened_at, opening_cash) VALUES (?, ?, ?, ?)').run(randomUUID(), req.user.id, now(), b.openingCash).lastInsertRowid;
    audit(db, { userId: req.user.id, action: 'caisse.ouverture', details: { fond: b.openingCash } });
    return { shift: db.prepare('SELECT * FROM shifts WHERE id = ?').get(id) };
  });

  app.get('/api/shift/current/x', async (req, reply) => {
    need(req.user, 'caisse.session');
    const s = currentShift() ?? fail(409, 'La caisse est fermée');
    reply.type('text/html');
    return zTicket(shop(), computeTotals(s.id), 'X');
  });

  app.post('/api/shift/close', async (req) => {
    need(req.user, 'caisse.session');
    const b = parse(z.object({ countedCash: money }), req.body);
    const s = currentShift() ?? fail(409, 'La caisse est déjà fermée');
    const openCount = (db.prepare("SELECT COUNT(*) n FROM orders WHERE shift_id = ? AND status = 'ouverte'").get(s.id) as any).n;
    if (openCount) fail(409, `${openCount} commande(s) encore ouverte(s). Encaissez-les ou annulez-les avant la clôture.`);
    const totals = db.transaction(() => {
      const zNumber = ((db.prepare('SELECT MAX(z_number) n FROM shifts').get() as any).n ?? 0) + 1;
      const t = computeTotals(s.id);
      const frozen = { ...t, zNumber, closedAt: now(), closedBy: req.user.name, countedCash: b.countedCash };
      db.prepare('UPDATE shifts SET closed_by = ?, closed_at = ?, counted_cash = ?, expected_cash = ?, z_number = ?, z_totals = ? WHERE id = ?')
        .run(req.user.id, frozen.closedAt, b.countedCash, t.expectedCash, zNumber, JSON.stringify(frozen), s.id);
      db.prepare('DELETE FROM sessions WHERE user_id IN (SELECT u.id FROM users u JOIN roles r ON r.id = u.role_id WHERE r.code = \'serveur\')').run();
      return frozen;
    })();
    syncer.kick(1000);
    audit(db, { userId: req.user.id, action: 'caisse.cloture', details: { z: totals.zNumber, ca: totals.net, ecart: b.countedCash - totals.expectedCash } });
    return { totals, ticket: zTicket(shop(), totals, 'Z') };
  });

  app.get('/api/shifts', async (req) => {
    need(req.user, 'rapports.voir');
    return db.prepare('SELECT id, opened_at, closed_at, z_number, opening_cash, counted_cash, expected_cash, z_totals FROM shifts ORDER BY id DESC LIMIT 200').all()
      .map((s: any) => ({ ...s, z_totals: s.z_totals ? JSON.parse(s.z_totals) : null }));
  });

  app.get('/api/shifts/:id/z', async (req: any, reply) => {
    need(req.user, 'rapports.voir');
    const s = db.prepare('SELECT z_totals FROM shifts WHERE id = ?').get(Number(req.params.id)) as any ?? fail(404, 'Introuvable');
    if (!s.z_totals) fail(409, 'Caisse pas encore clôturée');
    reply.type('text/html');
    return zTicket(shop(), JSON.parse(s.z_totals), 'Z');
  });

  // ---------- reports ----------
  app.get('/api/reports', async (req: any) => {
    need(req.user, 'rapports.voir');
    const q = parse(z.object({ from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/) }), req.query);
    // Dates are local café days; stored timestamps are UTC ISO, so compare on localtime.
    const range = "date(o.closed_at, 'localtime') BETWEEN ? AND ?";
    const totals = db.prepare(
      `SELECT COUNT(DISTINCT o.id) orders, COALESCE(SUM(l.qty*l.unit_price),0) gross FROM orders o JOIN order_lines l ON l.order_id = o.id AND l.cancelled_at IS NULL
       WHERE o.status = 'payee' AND ${range}`).get(q.from, q.to) as any;
    const discounts = (db.prepare(`SELECT COALESCE(SUM(discount),0) d FROM orders o WHERE o.status = 'payee' AND ${range}`).get(q.from, q.to) as any).d;
    return {
      orders: totals.orders, gross: totals.gross, discounts, net: totals.gross - discounts,
      average: totals.orders ? Math.round((totals.gross - discounts) / totals.orders) : 0,
      byProduct: db.prepare(
        `SELECT l.name, SUM(l.qty) qty, SUM(l.qty*l.unit_price) total FROM orders o JOIN order_lines l ON l.order_id = o.id AND l.cancelled_at IS NULL
         WHERE o.status = 'payee' AND ${range} GROUP BY l.product_id ORDER BY total DESC`).all(q.from, q.to),
      byWaiter: db.prepare(
        `SELECT u.name, COUNT(DISTINCT o.id) orders, SUM(l.qty*l.unit_price) total FROM orders o JOIN users u ON u.id = o.waiter_id
         JOIN order_lines l ON l.order_id = o.id AND l.cancelled_at IS NULL WHERE o.status = 'payee' AND ${range} GROUP BY u.id ORDER BY total DESC`).all(q.from, q.to),
      byMethod: db.prepare(
        `SELECT p.method, SUM(p.amount) total FROM payments p JOIN orders o ON o.id = p.order_id WHERE ${range} GROUP BY p.method`).all(q.from, q.to),
      byHour: db.prepare(
        `SELECT CAST(strftime('%H', o.closed_at, 'localtime') AS INTEGER) hour, COUNT(*) orders, SUM(p.amount) total FROM orders o JOIN payments p ON p.order_id = o.id
         WHERE o.status = 'payee' AND ${range} GROUP BY hour ORDER BY hour`).all(q.from, q.to),
      cancellations: db.prepare(
        `SELECT l.name, l.qty, l.qty*l.unit_price total, l.cancel_reason reason, l.cancelled_at at, u.name by_name FROM order_lines l
         JOIN orders o ON o.id = l.order_id LEFT JOIN users u ON u.id = l.cancelled_by
         WHERE l.cancelled_at IS NOT NULL AND l.sent_at IS NOT NULL AND date(l.cancelled_at, 'localtime') BETWEEN ? AND ? ORDER BY l.cancelled_at DESC`).all(q.from, q.to),
    };
  });

  // ---------- customers (ardoise) ----------
  const balances = `SELECT c.*, COALESCE((SELECT SUM(amount) FROM payments WHERE customer_id = c.id),0)
      - COALESCE((SELECT SUM(amount) FROM customer_settlements WHERE customer_id = c.id),0) AS balance FROM customers c`;
  app.get('/api/customers', async (req) => {
    if (!has(req.user, 'clients.gerer') && !has(req.user, 'paiements.encaisser')) fail(403, 'Accès refusé');
    return db.prepare(`${balances} WHERE c.active = 1 ORDER BY c.name`).all();
  });
  app.post('/api/customers', async (req) => {
    if (!has(req.user, 'clients.gerer') && !has(req.user, 'paiements.encaisser')) fail(403, 'Accès refusé');
    const b = parse(z.object({ name: z.string().trim().min(1).max(60), phone: z.string().trim().max(20).optional() }), req.body);
    const id = db.prepare('INSERT INTO customers (name, phone) VALUES (?, ?)').run(b.name, b.phone || null).lastInsertRowid;
    audit(db, { userId: req.user.id, action: 'client.cree', details: { nom: b.name } });
    return db.prepare(`${balances} WHERE c.id = ?`).get(id);
  });
  app.post('/api/customers/:id/settle', async (req: any) => {
    need(req.user, 'paiements.encaisser');
    const shift = currentShift() ?? fail(409, 'La caisse est fermée');
    const b = parse(z.object({ amount: money.min(1), method: z.enum(['especes', 'carte']) }), req.body);
    const c = db.prepare(`${balances} WHERE c.id = ?`).get(Number(req.params.id)) as any ?? fail(404, 'Client introuvable');
    if (b.amount > c.balance) fail(400, 'Montant supérieur au solde');
    db.prepare('INSERT INTO customer_settlements (customer_id, shift_id, method, amount, user_id, created_at) VALUES (?, ?, ?, ?, ?, ?)').run(c.id, shift.id, b.method, b.amount, req.user.id, now());
    syncer.kick();
    audit(db, { userId: req.user.id, action: 'ardoise.reglement', details: { client: c.name, montant: b.amount, mode: b.method } });
    return db.prepare(`${balances} WHERE c.id = ?`).get(c.id);
  });

  // ---------- management: menu ----------
  const catSchema = z.object({ name: z.string().trim().min(1).max(40), color: z.string().regex(/^#[0-9a-fA-F]{6}$/).default('#8a6d3b'), station: z.enum(['bar', 'cuisine', 'aucun']).default('bar'), sort: z.number().int().default(0), active: z.boolean().default(true) });
  const prodSchema = z.object({ categoryId: z.number().int(), name: z.string().trim().min(1).max(50), price: money, vatRate: z.number().int().refine((v) => [0, 7, 13, 19].includes(v), 'Taux TVA invalide').default(19), sort: z.number().int().default(0), active: z.boolean().default(true) });

  app.get('/api/admin/menu', async (req) => {
    need(req.user, 'menu.gerer');
    return { categories: db.prepare('SELECT * FROM categories ORDER BY sort, name').all(), products: db.prepare('SELECT * FROM products ORDER BY sort, name').all() };
  });
  app.post('/api/admin/categories', async (req) => {
    need(req.user, 'menu.gerer');
    const b = parse(catSchema, req.body);
    const id = db.prepare('INSERT INTO categories (name, color, station, sort, active) VALUES (?, ?, ?, ?, ?)').run(b.name, b.color, b.station, b.sort, b.active ? 1 : 0).lastInsertRowid;
    audit(db, { userId: req.user.id, action: 'menu.categorie', details: { id: Number(id), ...b } });
    return db.prepare('SELECT * FROM categories WHERE id = ?').get(id);
  });
  app.put('/api/admin/categories/:id', async (req: any) => {
    need(req.user, 'menu.gerer');
    const b = parse(catSchema, req.body);
    db.prepare('UPDATE categories SET name = ?, color = ?, station = ?, sort = ?, active = ? WHERE id = ?').run(b.name, b.color, b.station, b.sort, b.active ? 1 : 0, Number(req.params.id));
    audit(db, { userId: req.user.id, action: 'menu.categorie', details: { id: Number(req.params.id), ...b } });
    return db.prepare('SELECT * FROM categories WHERE id = ?').get(Number(req.params.id));
  });
  app.post('/api/admin/products', async (req) => {
    need(req.user, 'menu.gerer');
    const b = parse(prodSchema, req.body);
    const id = db.prepare('INSERT INTO products (category_id, name, price, vat_rate, sort, active) VALUES (?, ?, ?, ?, ?, ?)').run(b.categoryId, b.name, b.price, b.vatRate, b.sort, b.active ? 1 : 0).lastInsertRowid;
    audit(db, { userId: req.user.id, action: 'menu.article', details: { id: Number(id), ...b } });
    return db.prepare('SELECT * FROM products WHERE id = ?').get(id);
  });
  app.put('/api/admin/products/:id', async (req: any) => {
    need(req.user, 'menu.gerer');
    const b = parse(prodSchema, req.body);
    const before = db.prepare('SELECT price FROM products WHERE id = ?').get(Number(req.params.id)) as any ?? fail(404, 'Article introuvable');
    db.prepare('UPDATE products SET category_id = ?, name = ?, price = ?, vat_rate = ?, sort = ?, active = ? WHERE id = ?').run(b.categoryId, b.name, b.price, b.vatRate, b.sort, b.active ? 1 : 0, Number(req.params.id));
    audit(db, { userId: req.user.id, action: before.price !== b.price ? 'menu.prix' : 'menu.article', details: { id: Number(req.params.id), ancienPrix: before.price, ...b } });
    return db.prepare('SELECT * FROM products WHERE id = ?').get(Number(req.params.id));
  });

  // ---------- management: tables ----------
  const tableSchema = z.object({ name: z.string().trim().min(1).max(20), zone: z.string().trim().min(1).max(30).default('Salle'), sort: z.number().int().default(0), active: z.boolean().default(true) });
  app.get('/api/admin/tables', async (req) => { need(req.user, 'tables.gerer'); return db.prepare('SELECT * FROM dining_tables ORDER BY zone, sort, name').all(); });
  app.post('/api/admin/tables', async (req) => {
    need(req.user, 'tables.gerer');
    const b = parse(tableSchema, req.body);
    const id = db.prepare('INSERT INTO dining_tables (name, zone, sort, active) VALUES (?, ?, ?, ?)').run(b.name, b.zone, b.sort, b.active ? 1 : 0).lastInsertRowid;
    return db.prepare('SELECT * FROM dining_tables WHERE id = ?').get(id);
  });
  app.put('/api/admin/tables/:id', async (req: any) => {
    need(req.user, 'tables.gerer');
    const b = parse(tableSchema, req.body);
    db.prepare('UPDATE dining_tables SET name = ?, zone = ?, sort = ?, active = ? WHERE id = ?').run(b.name, b.zone, b.sort, b.active ? 1 : 0, Number(req.params.id));
    return db.prepare('SELECT * FROM dining_tables WHERE id = ?').get(Number(req.params.id));
  });

  // ---------- management: users & roles ----------
  const isLastAdmin = (userId: number) => {
    const admins = db.prepare("SELECT u.id FROM users u JOIN roles r ON r.id = u.role_id WHERE r.code = 'admin' AND u.active = 1").all() as any[];
    return admins.length === 1 && admins[0].id === userId;
  };
  app.get('/api/admin/users', async (req) => {
    need(req.user, 'utilisateurs.gerer');
    return db.prepare('SELECT u.id, u.name, u.role_id, u.active, u.created_at, r.name AS role FROM users u JOIN roles r ON r.id = u.role_id ORDER BY u.active DESC, r.id, u.name').all();
  });
  app.post('/api/admin/users', async (req) => {
    need(req.user, 'utilisateurs.gerer');
    const b = parse(z.object({ name: z.string().trim().min(1).max(40), roleId: z.number().int(), pin }), req.body);
    db.prepare('SELECT id FROM roles WHERE id = ?').get(b.roleId) ?? fail(400, 'Rôle invalide');
    const id = db.prepare('INSERT INTO users (name, role_id, pin_hash) VALUES (?, ?, ?)').run(b.name, b.roleId, hashPin(b.pin)).lastInsertRowid;
    audit(db, { userId: req.user.id, action: 'utilisateur.cree', details: { id: Number(id), nom: b.name, role: b.roleId } });
    return { id: Number(id) };
  });
  app.put('/api/admin/users/:id', async (req: any) => {
    need(req.user, 'utilisateurs.gerer');
    const id = Number(req.params.id);
    const b = parse(z.object({ name: z.string().trim().min(1).max(40), roleId: z.number().int(), active: z.boolean(), pin: pin.optional() }), req.body);
    const adminRole = (db.prepare("SELECT id FROM roles WHERE code = 'admin'").get() as any).id;
    if (isLastAdmin(id) && (!b.active || b.roleId !== adminRole)) fail(409, 'Impossible : c’est le dernier administrateur');
    db.prepare('UPDATE users SET name = ?, role_id = ?, active = ? WHERE id = ?').run(b.name, b.roleId, b.active ? 1 : 0, id);
    if (b.pin) db.prepare('UPDATE users SET pin_hash = ?, failed_attempts = 0, locked_until = NULL WHERE id = ?').run(hashPin(b.pin), id);
    endUserSessions(db, id); // new rights apply immediately
    audit(db, { userId: req.user.id, action: 'utilisateur.modifie', details: { id, nom: b.name, role: b.roleId, actif: b.active, codeChange: !!b.pin } });
    return { ok: true };
  });
  app.get('/api/admin/roles', async (req) => {
    need(req.user, 'utilisateurs.gerer');
    return { roles: (db.prepare('SELECT * FROM roles ORDER BY id').all() as any[]).map((r) => ({ ...r, permissions: JSON.parse(r.permissions) })), permissions: PERMISSIONS };
  });
  app.put('/api/admin/roles/:id', async (req: any) => {
    need(req.user, 'utilisateurs.gerer');
    const b = parse(z.object({ permissions: z.array(z.enum(ALL_PERMISSIONS as [Permission, ...Permission[]])) }), req.body);
    const r = db.prepare('SELECT * FROM roles WHERE id = ?').get(Number(req.params.id)) as any ?? fail(404, 'Rôle introuvable');
    if (r.code === 'admin') fail(409, 'Le rôle Administrateur garde tous les droits');
    db.prepare('UPDATE roles SET permissions = ? WHERE id = ?').run(JSON.stringify(b.permissions), r.id);
    db.prepare('DELETE FROM sessions WHERE user_id IN (SELECT id FROM users WHERE role_id = ?)').run(r.id);
    audit(db, { userId: req.user.id, action: 'role.modifie', details: { role: r.code, avant: JSON.parse(r.permissions), apres: b.permissions } });
    return { ok: true };
  });

  // ---------- settings ----------
  const SETTINGS = ['cafe.nom', 'cafe.adresse', 'cafe.tel', 'cafe.mf', 'ticket.pied', 'ticket.timbre', 'imprimante.ticket', 'imprimante.bar', 'imprimante.cuisine', 'verrouillage.apres_paiement'] as const;
  app.get('/api/settings', async (req) => {
    // Printer names are needed by every till user; the rest only by admins.
    // Sync secrets never leave the server.
    const all = Object.fromEntries((db.prepare("SELECT key, value FROM settings WHERE key NOT LIKE 'sync.%'").all() as any[]).map((r) => [r.key, r.value]));
    if (has(req.user, 'parametres.gerer')) return all;
    return Object.fromEntries(Object.entries(all).filter(([k]) => k.startsWith('imprimante.') || k === 'cafe.nom' || k === 'verrouillage.apres_paiement'));
  });
  app.put('/api/settings', async (req) => {
    need(req.user, 'parametres.gerer');
    const b = parse(z.record(z.enum(SETTINGS), z.string().max(200)), req.body);
    if (b['ticket.timbre'] && !/^\d{1,6}$/.test(b['ticket.timbre'])) fail(400, 'Timbre invalide');
    const set = db.prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)');
    db.transaction(() => { for (const [k, v] of Object.entries(b)) set.run(k, v); })();
    audit(db, { userId: req.user.id, action: 'parametres', details: b });
    return { ok: true };
  });

  // ---------- online sync ----------
  function liveSnapshot() {
    const sh = currentShift();
    const open = db.prepare("SELECT id FROM orders WHERE status = 'ouverte'").all() as any[];
    const t = sh ? computeTotals(sh.id) : null;
    return {
      at: now(),
      shift: t && { opened_at: t.openedAt, opened_by: t.openedBy, orders: t.orders, net: t.net, by_method: t.byMethod, expected_cash: t.expectedCash, cancelled_lines: t.cancelledLines, cancelled_value: t.cancelledValue },
      open_orders: open.length,
      open_total: open.reduce((s, o) => s + orderTotals(o.id).total, 0),
    };
  }

  app.get('/api/sync', async (req) => {
    if (!has(req.user, 'parametres.gerer') && !has(req.user, 'rapports.voir')) fail(403, 'Accès refusé');
    return syncer.status();
  });
  app.put('/api/sync', async (req) => {
    need(req.user, 'parametres.gerer');
    const b = parse(z.object({ code: z.string().max(4000) }), req.body);
    let cfg;
    try { cfg = parseLinkCode(b.code); } catch (e: any) { return fail(400, e.message); }
    syncer.setConfig(cfg);
    audit(db, { userId: req.user.id, action: 'synchro.liee', details: { url: cfg.url } });
    return syncer.status();
  });
  app.delete('/api/sync', async (req) => {
    need(req.user, 'parametres.gerer');
    syncer.setConfig(null);
    audit(db, { userId: req.user.id, action: 'synchro.deliee' });
    return syncer.status();
  });
  app.post('/api/sync/now', async (req) => {
    if (!has(req.user, 'parametres.gerer') && !has(req.user, 'rapports.voir')) fail(403, 'Accès refusé');
    await syncer.run();
    return syncer.status();
  });

  // ---------- audit ----------
  app.get('/api/audit', async (req: any) => {
    need(req.user, 'journal.voir');
    const rows = db.prepare(
      `SELECT a.id, a.at, a.action, a.details, u.name AS user_name, v.name AS approver_name FROM audit_log a
       LEFT JOIN users u ON u.id = a.user_id LEFT JOIN users v ON v.id = a.authorized_by ORDER BY a.id DESC LIMIT 500`).all() as any[];
    return { intact: verifyAuditChain(db) === null, entries: rows.map((r) => ({ ...r, details: JSON.parse(r.details) })) };
  });

  return app;
}

export function seedDemo(db: DB) {
  const cat = db.prepare('INSERT INTO categories (name, color, station, sort) VALUES (?, ?, ?, ?)');
  const prod = db.prepare('INSERT INTO products (category_id, name, price, vat_rate, sort) VALUES (?, ?, ?, ?, ?)');
  const menu: [string, string, string, [string, number][]][] = [
    ['Cafés', '#6b4423', 'bar', [['Express', 1500], ['Capucin', 1800], ['Café crème', 2200], ['Direct', 2000], ['Américain', 2500]]],
    ['Thés', '#2f6b3a', 'bar', [['Thé vert', 1500], ['Thé aux amandes', 3500], ['Thé aux pignons', 5000], ['Infusion', 2000]]],
    ['Boissons', '#1f5f8b', 'bar', [['Eau 0,5 L', 1000], ['Eau 1 L', 1500], ['Soda', 2500], ['Jus d’orange', 4500], ['Citronnade', 3500]]],
    ['Viennoiseries', '#b8860b', 'aucun', [['Croissant', 1200], ['Pain au chocolat', 1500], ['Cake', 2000]]],
    ['Snack', '#a63d2f', 'cuisine', [['Sandwich thon', 5500], ['Chapati', 6000], ['Omelette', 4500], ['Crêpe Nutella', 6500]]],
  ];
  menu.forEach(([name, color, station, items], i) => {
    const cid = cat.run(name, color, station, i).lastInsertRowid;
    items.forEach(([n, p], j) => prod.run(cid, n, p, 19, j));
  });
  const t = db.prepare('INSERT INTO dining_tables (name, zone, sort) VALUES (?, ?, ?)');
  for (let i = 1; i <= 12; i++) t.run(String(i), 'Salle', i);
  for (let i = 1; i <= 6; i++) t.run(`T${i}`, 'Terrasse', i);
}
