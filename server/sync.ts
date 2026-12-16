import type { DB } from './db.js';

/**
 * Sends closed sales, Z reports and tab settlements to the online database (Supabase)
 * whenever internet is available. Everything stays local first: the caisse never waits on the network.
 *
 * The caisse only holds a device token. It can call one function online (sync_push) and cannot read anything.
 */

export interface SyncConfig { url: string; key: string; token: string }

export function parseLinkCode(code: string): SyncConfig {
  const m = /^CAISSE1\.([A-Za-z0-9_-]+)$/.exec(code.trim());
  if (!m) throw new Error('Code de liaison invalide');
  let c: any;
  try { c = JSON.parse(Buffer.from(m[1], 'base64url').toString('utf8')); } catch { throw new Error('Code de liaison invalide'); }
  if (typeof c.u !== 'string' || !/^https:\/\/[a-z0-9.-]+(:\d+)?$/i.test(c.u.replace(/\/$/, ''))) throw new Error('Adresse invalide dans le code');
  if (typeof c.k !== 'string' || c.k.length < 20 || c.k.length > 2000) throw new Error('Clé invalide dans le code');
  if (typeof c.t !== 'string' || !/^[0-9a-f]{64}$/.test(c.t)) throw new Error('Jeton invalide dans le code');
  return { url: c.u.replace(/\/$/, ''), key: c.k, token: c.t };
}

export function makeLinkCode(c: SyncConfig) {
  return 'CAISSE1.' + Buffer.from(JSON.stringify({ u: c.url, k: c.key, t: c.token })).toString('base64url');
}

const BATCH = 200;

export class Syncer {
  lastSuccess: string | null = null;
  lastError: string | null = null;
  running = false;
  private timer: NodeJS.Timeout | null = null;
  private soon: NodeJS.Timeout | null = null;

  constructor(private db: DB, private live: () => unknown, private fetchImpl: typeof fetch = fetch) {}

  config(): SyncConfig | null {
    const get = (k: string) => (this.db.prepare('SELECT value FROM settings WHERE key = ?').get(k) as { value: string } | undefined)?.value;
    const url = get('sync.url'), key = get('sync.key'), token = get('sync.token');
    return url && key && token ? { url, key, token } : null;
  }

  setConfig(c: SyncConfig | null) {
    const set = this.db.prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)');
    const del = this.db.prepare('DELETE FROM settings WHERE key = ?');
    this.db.transaction(() => {
      for (const [k, v] of [['sync.url', c?.url], ['sync.key', c?.key], ['sync.token', c?.token]] as const) (v ? set.run(k, v) : del.run(k));
    })();
    this.lastError = null;
    if (c) this.kick(0);
  }

  pending() {
    const n = (sql: string) => (this.db.prepare(sql).get() as { n: number }).n;
    return {
      orders: n(`SELECT COUNT(*) n FROM orders o WHERE o.status != 'ouverte' AND NOT EXISTS (SELECT 1 FROM sync_log s WHERE s.kind = 'order' AND s.ref = o.uuid)`),
      shifts: n(`SELECT COUNT(*) n FROM shifts h WHERE h.closed_at IS NOT NULL AND NOT EXISTS (SELECT 1 FROM sync_log s WHERE s.kind = 'shift' AND s.ref = h.uuid)`),
      settlements: n(`SELECT COUNT(*) n FROM customer_settlements c WHERE NOT EXISTS (SELECT 1 FROM sync_log s WHERE s.kind = 'settlement' AND s.ref = CAST(c.id AS TEXT))`),
    };
  }

  status() {
    const c = this.config();
    return { linked: !!c, url: c?.url ?? null, lastSuccess: this.lastSuccess, lastError: this.lastError, pending: this.pending() };
  }

  start(intervalMs = 60_000) {
    this.stop();
    this.timer = setInterval(() => this.run().catch(() => {}), intervalMs);
    this.kick(3000);
  }
  stop() { if (this.timer) clearInterval(this.timer); if (this.soon) clearTimeout(this.soon); this.timer = this.soon = null; }

  /** Schedules a sync shortly (after a payment or a Z), without blocking the caller. */
  kick(delayMs = 5000) {
    if (this.soon) clearTimeout(this.soon);
    this.soon = setTimeout(() => this.run().catch(() => {}), delayMs);
    this.soon.unref?.();
  }

  buildPayload() {
    const orders = this.db.prepare(
      `SELECT o.id, o.uuid, o.number, s.uuid AS shift_uuid, t.name AS table_name, o.kind, u.name AS waiter, o.status,
              o.discount, o.discount_reason, o.created_at, o.closed_at
         FROM orders o JOIN shifts s ON s.id = o.shift_id JOIN users u ON u.id = o.waiter_id LEFT JOIN dining_tables t ON t.id = o.table_id
        WHERE o.status != 'ouverte' AND NOT EXISTS (SELECT 1 FROM sync_log x WHERE x.kind = 'order' AND x.ref = o.uuid)
        ORDER BY o.id LIMIT ${BATCH}`).all() as any[];
    const linesQ = this.db.prepare(
      `SELECT l.name AS product, c.name AS category, l.qty, l.unit_price, l.vat_rate, l.note, l.sent_at IS NOT NULL AS sent,
              l.cancelled_at IS NOT NULL AS cancelled, l.cancel_reason, cu.name AS cancelled_by
         FROM order_lines l JOIN products p ON p.id = l.product_id JOIN categories c ON c.id = p.category_id
         LEFT JOIN users cu ON cu.id = l.cancelled_by WHERE l.order_id = ? ORDER BY l.id`);
    const payQ = this.db.prepare(
      `SELECT p.uuid, p.method, p.amount, c.name AS customer, p.created_at FROM payments p LEFT JOIN customers c ON c.id = p.customer_id WHERE p.order_id = ?`);
    const outOrders = orders.map((o) => {
      const lines = (linesQ.all(o.id) as any[]).map((l) => ({ ...l, sent: !!l.sent, cancelled: !!l.cancelled }));
      const payments = payQ.all(o.id) as any[];
      const subtotal = lines.filter((l) => !l.cancelled).reduce((s, l) => s + l.qty * l.unit_price, 0);
      const paid = payments.reduce((s, p) => s + p.amount, 0);
      // A paid order's total is what was paid; anything above (subtotal - discount) is the fiscal stamp.
      const st = o.status === 'payee' ? Math.max(0, paid - Math.max(0, subtotal - o.discount)) : 0;
      const { id, ...rest } = o;
      void id;
      return { ...rest, subtotal, stamp: st, total: o.status === 'payee' ? paid : 0, lines, payments };
    });
    const shifts = this.db.prepare(
      `SELECT h.uuid, h.z_number, h.opened_at, h.closed_at, a.name AS opened_by, c.name AS closed_by, h.opening_cash, h.counted_cash, h.expected_cash, h.z_totals
         FROM shifts h JOIN users a ON a.id = h.opened_by LEFT JOIN users c ON c.id = h.closed_by
        WHERE h.closed_at IS NOT NULL AND NOT EXISTS (SELECT 1 FROM sync_log x WHERE x.kind = 'shift' AND x.ref = h.uuid) ORDER BY h.id LIMIT 50`).all() as any[];
    const settlements = this.db.prepare(
      `SELECT s.id AS local_id, c.name AS customer, s.method, s.amount, s.created_at FROM customer_settlements s JOIN customers c ON c.id = s.customer_id
        WHERE NOT EXISTS (SELECT 1 FROM sync_log x WHERE x.kind = 'settlement' AND x.ref = CAST(s.id AS TEXT)) ORDER BY s.id LIMIT ${BATCH}`).all() as any[];
    return {
      orders: outOrders,
      shifts: shifts.map(({ z_totals, ...s }) => ({ ...s, totals: JSON.parse(z_totals) })),
      settlements,
      live: this.live(),
    };
  }

  /** One sync round. Loops while there is a backlog (e.g. after days offline). */
  async run(): Promise<boolean> {
    const c = this.config();
    if (!c || this.running) return false;
    this.running = true;
    try {
      for (let round = 0; round < 50; round++) {
        const payload = this.buildPayload();
        const r = await this.fetchImpl(`${c.url}/rest/v1/rpc/sync_push`, {
          method: 'POST',
          headers: { apikey: c.key, authorization: `Bearer ${c.key}`, 'content-type': 'application/json' },
          body: JSON.stringify({ p_token: c.token, p_payload: payload }),
          signal: AbortSignal.timeout(20_000),
        });
        if (!r.ok) {
          const body = await r.text().catch(() => '');
          throw new Error(/jeton invalide/.test(body) ? 'Caisse non reconnue en ligne (jeton révoqué ?)' : `Serveur en ligne : erreur ${r.status}`);
        }
        const mark = this.db.prepare('INSERT OR IGNORE INTO sync_log (kind, ref, synced_at) VALUES (?, ?, ?)');
        const at = new Date().toISOString();
        this.db.transaction(() => {
          for (const o of payload.orders) mark.run('order', o.uuid, at);
          for (const s of payload.shifts) mark.run('shift', s.uuid, at);
          for (const s of payload.settlements) mark.run('settlement', String(s.local_id), at);
        })();
        this.lastSuccess = at;
        this.lastError = null;
        if (payload.orders.length < BATCH && payload.settlements.length < BATCH && payload.shifts.length < 50) break;
      }
      return true;
    } catch (e: any) {
      this.lastError = e.name === 'TimeoutError' || /fetch failed|ENOTFOUND|ECONNREFUSED/.test(String(e.message) + String(e.cause?.code))
        ? 'Pas de connexion internet (les ventes restent en attente)' : e.message;
      return false;
    } finally {
      this.running = false;
    }
  }
}
