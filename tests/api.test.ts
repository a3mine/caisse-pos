import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { before, describe, test } from 'node:test';
import Database from 'better-sqlite3-multiple-ciphers';
import { buildApp } from '../server/app.js';
import { openDatabase } from '../server/db.js';
import { verifyAuditChain } from '../server/security.js';

const dir = mkdtempSync(join(tmpdir(), 'caisse-test-'));
const db = openDatabase(join(dir, 'test.db'), 'cle-de-test');
const app = buildApp(db);

async function call(method: string, url: string, body?: unknown, token?: string) {
  const r = await app.inject({ method: method as any, url, payload: body as any, headers: token ? { authorization: `Bearer ${token}` } : {} });
  const isJson = r.headers['content-type']?.toString().includes('json');
  return { status: r.statusCode, body: isJson ? r.json() : r.body };
}
const ok = async (...a: Parameters<typeof call>) => {
  const r = await call(...a);
  assert.ok(r.status < 300, `${a[0]} ${a[1]} → ${r.status} ${JSON.stringify(r.body)}`);
  return r.body;
};

let admin: string, caissier: string, serveur: string, serveur2: string;
let ids: Record<string, number> = {};

before(async () => {
  await ok('POST', '/api/setup', { cafeName: 'Café Test', adminName: 'Ahmed', pin: '1234', demo: true });
  const users = await ok('GET', '/api/users/public');
  admin = (await ok('POST', '/api/login', { userId: users[0].id, pin: '1234' })).token;
  const roles = (await ok('GET', '/api/admin/roles', undefined, admin)).roles;
  const role = (c: string) => roles.find((r: any) => r.code === c).id;
  ids.gerant = (await ok('POST', '/api/admin/users', { name: 'Gérant', roleId: role('gerant'), pin: '5555' }, admin)).id;
  ids.caissier = (await ok('POST', '/api/admin/users', { name: 'Caissier', roleId: role('caissier'), pin: '2222' }, admin)).id;
  ids.serveur = (await ok('POST', '/api/admin/users', { name: 'Sami', roleId: role('serveur'), pin: '3333' }, admin)).id;
  ids.serveur2 = (await ok('POST', '/api/admin/users', { name: 'Nour', roleId: role('serveur'), pin: '4444' }, admin)).id;
  caissier = (await ok('POST', '/api/login', { userId: ids.caissier, pin: '2222' })).token;
  serveur = (await ok('POST', '/api/login', { userId: ids.serveur, pin: '3333' })).token;
  serveur2 = (await ok('POST', '/api/login', { userId: ids.serveur2, pin: '4444' })).token;
});

describe('sécurité', () => {
  test('setup ne peut pas être refait', async () => {
    assert.equal((await call('POST', '/api/setup', { cafeName: 'X', adminName: 'Pirate', pin: '0000' })).status, 409);
  });

  test('API refusée sans session', async () => {
    assert.equal((await call('GET', '/api/menu')).status, 401);
    assert.equal((await call('GET', '/api/menu', undefined, 'faux-jeton')).status, 401);
  });

  test('les codes PIN ne sont pas stockés en clair', () => {
    const rows = db.prepare('SELECT pin_hash FROM users').all() as any[];
    for (const r of rows) assert.match(r.pin_hash, /^scrypt\$/);
  });

  test('blocage après 5 mauvais codes', async () => {
    for (let i = 0; i < 4; i++) assert.equal((await call('POST', '/api/login', { userId: ids.gerant, pin: '0000' })).status, 401);
    assert.equal((await call('POST', '/api/login', { userId: ids.gerant, pin: '0000' })).status, 429);
    // even the right PIN is refused while locked
    assert.equal((await call('POST', '/api/login', { userId: ids.gerant, pin: '5555' })).status, 429);
    db.prepare('UPDATE users SET locked_until = NULL WHERE id = ?').run(ids.gerant);
  });

  test('un serveur ne peut pas gérer menu, utilisateurs, rapports, paramètres, journal', async () => {
    for (const [m, u, b] of [
      ['GET', '/api/admin/menu'], ['POST', '/api/admin/products', { categoryId: 1, name: 'x', price: 1 }],
      ['GET', '/api/admin/users'], ['POST', '/api/admin/users', { name: 'x', roleId: 1, pin: '9999' }],
      ['GET', '/api/reports?from=2026-01-01&to=2026-12-31'], ['PUT', '/api/settings', { 'cafe.nom': 'x' }],
      ['GET', '/api/audit'], ['POST', '/api/shift/open', { openingCash: 0 }],
    ] as [string, string, unknown?][]) {
      assert.equal((await call(m, u, b, serveur)).status, 403, `${m} ${u}`);
    }
  });

  test('un caissier ne peut pas créer d’utilisateur ni changer les prix', async () => {
    assert.equal((await call('POST', '/api/admin/users', { name: 'x', roleId: 1, pin: '9999' }, caissier)).status, 403);
    assert.equal((await call('PUT', '/api/admin/products/1', { categoryId: 1, name: 'Express', price: 1 }, caissier)).status, 403);
  });

  test('le fichier de base est chiffré', () => {
    assert.throws(() => new Database(join(dir, 'test.db')).prepare('SELECT * FROM users').all());
  });
});

describe('service', () => {
  let orderId: number;

  test('commande impossible caisse fermée', async () => {
    assert.equal((await call('POST', '/api/orders', { tableId: 1 }, serveur)).status, 409);
  });

  test('ouverture de caisse', async () => {
    await ok('POST', '/api/shift/open', { openingCash: 50_000 }, caissier);
  });

  test('le serveur prend une commande et l’envoie', async () => {
    const o = await ok('POST', '/api/orders', { tableId: 1 }, serveur);
    orderId = o.id;
    await ok('POST', `/api/orders/${o.id}/lines`, { productId: 1, qty: 2 }, serveur); // 2 express = 3,000
    await ok('POST', `/api/orders/${o.id}/lines`, { productId: 1 }, serveur);          // merged → 3
    const r = await ok('POST', `/api/orders/${o.id}/lines`, { productId: 18, note: 'sans mayo' }, serveur); // sandwich 5,500
    assert.equal(r.lines.length, 2);
    assert.equal(r.totals.total, 3 * 1500 + 5500);
    const sent = await ok('POST', `/api/orders/${o.id}/send`, {}, serveur);
    assert.deepEqual(sent.tickets.map((t: any) => t.station).sort(), ['bar', 'cuisine']);
    assert.match(sent.tickets.find((t: any) => t.station === 'cuisine').html, /sans mayo/);
  });

  test('un autre serveur ne voit pas cette commande', async () => {
    assert.equal((await call('GET', `/api/orders/${orderId}`, undefined, serveur2)).status, 403);
    assert.equal((await call('POST', `/api/orders/${orderId}/lines`, { productId: 1 }, serveur2)).status, 403);
  });

  test('le serveur ne peut pas encaisser', async () => {
    assert.equal((await call('POST', `/api/orders/${orderId}/pay`, { payments: [{ method: 'especes', amount: 10000 }] }, serveur)).status, 403);
  });

  test('annuler un article envoyé demande le code gérant', async () => {
    const o = await ok('GET', `/api/orders/${orderId}`, undefined, serveur);
    const line = o.lines[0];
    const r1 = await call('POST', `/api/orders/${orderId}/lines/${line.id}/cancel`, { reason: 'erreur' }, serveur);
    assert.equal(r1.status, 403);
    assert.match(r1.body.error, /APPROBATION_REQUISE/);
    // a serveur cannot approve for another serveur
    assert.equal((await call('POST', `/api/orders/${orderId}/lines/${line.id}/cancel`, { reason: 'erreur', approval: { approverId: ids.serveur2, pin: '4444' } }, serveur)).status, 403);
    // wrong manager PIN
    assert.equal((await call('POST', `/api/orders/${orderId}/lines/${line.id}/cancel`, { reason: 'erreur', approval: { approverId: ids.gerant, pin: '0000' } }, serveur)).status, 403);
    const r = await ok('POST', `/api/orders/${orderId}/lines/${line.id}/cancel`, { reason: 'erreur de saisie', approval: { approverId: ids.gerant, pin: '5555' } }, serveur);
    assert.equal(r.order.totals.total, 5500);
    assert.match(r.tickets[0].html, /ANNULATION/);
  });

  test('remise sans droit refusée, avec code gérant acceptée', async () => {
    assert.equal((await call('POST', `/api/orders/${orderId}/discount`, { percent: 10, reason: 'fidèle' }, caissier)).status, 403);
    const o = await ok('POST', `/api/orders/${orderId}/discount`, { amount: 500, reason: 'client fidèle', approval: { approverId: ids.gerant, pin: '5555' } }, caissier);
    assert.equal(o.totals.total, 5000);
  });

  test('paiement mixte et rendu monnaie', async () => {
    assert.equal((await call('POST', `/api/orders/${orderId}/pay`, { payments: [{ method: 'especes', amount: 6000 }] }, caissier)).status, 400);
    const r = await ok('POST', `/api/orders/${orderId}/pay`, { payments: [{ method: 'carte', amount: 2000 }, { method: 'especes', amount: 3000 }], tendered: 5000 }, caissier);
    assert.equal(r.paid, true);
    assert.equal(r.change, 2000);
    assert.match(r.receipt, /TOTAL DT/);
    assert.equal((await call('POST', `/api/orders/${orderId}/lines`, { productId: 1 }, serveur)).status, 409);
  });

  test('ardoise client', async () => {
    const c = await ok('POST', '/api/customers', { name: 'Mohamed' }, caissier);
    const o = await ok('POST', '/api/orders', { tableId: null }, caissier);
    await ok('POST', `/api/orders/${o.id}/lines`, { productId: 2 }, caissier); // capucin 1,800
    await ok('POST', `/api/orders/${o.id}/pay`, { payments: [{ method: 'ardoise', amount: 1800, customerId: c.id }] }, caissier);
    const list = await ok('GET', '/api/customers', undefined, caissier);
    assert.equal(list.find((x: any) => x.id === c.id).balance, 1800);
    await ok('POST', `/api/customers/${c.id}/settle`, { amount: 1000, method: 'especes' }, caissier);
  });

  test('clôture refusée tant qu’une commande est ouverte', async () => {
    const o = await ok('POST', '/api/orders', { tableId: 2 }, serveur2);
    await ok('POST', `/api/orders/${o.id}/lines`, { productId: 1 }, serveur2);
    assert.equal((await call('POST', '/api/shift/close', { countedCash: 0 }, caissier)).status, 409);
    await ok('POST', `/api/orders/${o.id}/cancel`, { reason: 'client parti' }, serveur2); // never sent → no approval
  });

  test('clôture Z : totaux justes et figés', async () => {
    const r = await ok('POST', '/api/shift/close', { countedCash: 54_000 }, caissier);
    const z = r.totals;
    assert.equal(z.zNumber, 1);
    assert.equal(z.net, 5000 + 1800);
    assert.deepEqual(z.byMethod, { especes: 3000, carte: 2000, ardoise: 1800 });
    assert.equal(z.expectedCash, 50_000 + 3000 + 1000);
    assert.equal(z.cancelledLines, 1);
    assert.match(r.ticket, /RAPPORT Z/);
    assert.throws(() => db.prepare('UPDATE shifts SET counted_cash = 0 WHERE z_number = 1').run(), /Z déjà clôturé/);
    // serveurs are logged out at Z
    assert.equal((await call('GET', '/api/me', undefined, serveur)).status, 401);
  });

  test('rapports', async () => {
    const d = new Date();
    const today = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    const r = await ok('GET', `/api/reports?from=${today}&to=${today}`, undefined, admin);
    assert.equal(r.orders, 2);
    assert.equal(r.net, 6800);
  });

  test('journal infalsifiable', async () => {
    const a = await ok('GET', '/api/audit', undefined, admin);
    assert.equal(a.intact, true);
    assert.ok(a.entries.some((e: any) => e.action === 'article.annule' && e.approver_name === 'Gérant'));
    assert.throws(() => db.prepare('DELETE FROM audit_log').run(), /lecture seule/);
    assert.throws(() => db.prepare("UPDATE audit_log SET action = 'x'").run(), /lecture seule/);
    assert.equal(verifyAuditChain(db), null);
  });

  test('on ne peut pas retirer le dernier administrateur', async () => {
    const me = await ok('GET', '/api/me', undefined, admin);
    assert.equal((await call('PUT', `/api/admin/users/${me.user.id}`, { name: 'Ahmed', roleId: 2, active: true }, admin)).status, 409);
  });

  test('modifier un rôle déconnecte ses utilisateurs', async () => {
    const t = (await ok('POST', '/api/login', { userId: ids.caissier, pin: '2222' })).token;
    const roles = (await ok('GET', '/api/admin/roles', undefined, admin)).roles;
    const r = roles.find((x: any) => x.code === 'caissier');
    await ok('PUT', `/api/admin/roles/${r.id}`, { permissions: r.permissions.filter((p: string) => p !== 'paiements.encaisser') }, admin);
    assert.equal((await call('GET', '/api/me', undefined, t)).status, 401);
    const t2 = (await ok('POST', '/api/login', { userId: ids.caissier, pin: '2222' })).token;
    assert.ok(!(await ok('GET', '/api/me', undefined, t2)).user.permissions.includes('paiements.encaisser'));
  });
});
