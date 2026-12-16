// End-to-end sync test: the caisse pushes to the real SQL migration running on a local PostgreSQL.
// Runs only when PG_TEST_URL is set (database prepared by supabase/tests/run.sh), e.g.
//   PG_TEST_URL=postgres://postgres@localhost:5433/caisse_test?host=/tmp/pg npm test
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import pg from 'pg';
import { buildApp } from '../server/app.js';
import { openDatabase } from '../server/db.js';
import { makeLinkCode, parseLinkCode } from '../server/sync.js';

const PG = process.env.PG_TEST_URL;

test('code de liaison : aller-retour et rejets', () => {
  const cfg = { url: 'https://abc.supabase.co', key: 'x'.repeat(40), token: 'a'.repeat(64) };
  assert.deepEqual(parseLinkCode(makeLinkCode(cfg)), cfg);
  assert.throws(() => parseLinkCode('n importe quoi'));
  assert.throws(() => parseLinkCode(makeLinkCode({ ...cfg, url: 'http://evil.example' })));
  assert.throws(() => parseLinkCode(makeLinkCode({ ...cfg, token: 'court' })));
});

test('hors ligne : les ventes restent en attente', async () => {
  const db = openDatabase(join(mkdtempSync(join(tmpdir(), 'caisse-')), 'a.db'), 'k');
  const failing = (async () => { throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'ENOTFOUND' } }); }) as any;
  const app = buildApp(db, { fetchImpl: failing });
  await app.ready();
  app.syncer.setConfig({ url: 'https://abc.supabase.co', key: 'x'.repeat(40), token: 'a'.repeat(64) });
  assert.equal(await app.syncer.run(), false);
  assert.match(app.syncer.lastError!, /Pas de connexion/);
  app.syncer.stop();
});

test('synchronisation réelle vers PostgreSQL', { skip: !PG }, async () => {
  const client = new pg.Client({ connectionString: PG });
  await client.connect();
  after(() => client.end());
  await client.query("insert into auth.users values ('33333333-3333-3333-3333-333333333333') on conflict do nothing");
  await client.query("set role authenticated; set request.jwt.claim.sub = '33333333-3333-3333-3333-333333333333'");
  const cafe = (await client.query("select public.create_cafe('Café Sync') id")).rows[0].id;
  const token = (await client.query('select public.create_device($1) t', [cafe])).rows[0].t;
  await client.query('reset role');

  // fetch stand-in for PostgREST: calls the RPC as the anon role, like Supabase does.
  const fakeFetch = (async (url: string, init: any) => {
    assert.match(url, /\/rest\/v1\/rpc\/sync_push$/);
    const b = JSON.parse(init.body);
    try {
      await client.query('set role anon');
      const r = await client.query('select public.sync_push($1, $2::jsonb) r', [b.p_token, JSON.stringify(b.p_payload)]);
      return new Response(JSON.stringify(r.rows[0].r), { status: 200 });
    } catch (e: any) {
      return new Response(JSON.stringify({ message: e.message }), { status: 400 });
    } finally { await client.query('reset role'); }
  }) as any;

  const db = openDatabase(join(mkdtempSync(join(tmpdir(), 'caisse-')), 'b.db'), 'k');
  const app = buildApp(db, { fetchImpl: fakeFetch });
  const call = async (method: string, url: string, body?: any, token?: string) => {
    const r = await app.inject({ method: method as any, url, payload: body, headers: token ? { authorization: `Bearer ${token}` } : {} });
    assert.ok(r.statusCode < 300, `${url} ${r.body}`);
    return r.json();
  };
  await call('POST', '/api/setup', { cafeName: 'Sync', adminName: 'A', pin: '1234', demo: true });
  const t = (await call('POST', '/api/login', { userId: 1, pin: '1234' })).token;
  await call('PUT', '/api/sync', { code: makeLinkCode({ url: 'https://test.supabase.co', key: 'k'.repeat(40), token }) }, t);
  await call('POST', '/api/shift/open', { openingCash: 20000 }, t);
  for (let i = 0; i < 3; i++) {
    const o = await call('POST', '/api/orders', { tableId: i + 1 }, t);
    await call('POST', `/api/orders/${o.id}/lines`, { productId: 1, qty: 2 }, t);
    await call('POST', `/api/orders/${o.id}/send`, {}, t);
    await call('POST', `/api/orders/${o.id}/pay`, { payments: [{ method: 'especes', amount: 3000 }] }, t);
  }
  let st = await call('POST', '/api/sync/now', {}, t);
  assert.equal(st.lastError, null);
  assert.equal(st.pending.orders, 0);
  await call('POST', '/api/shift/close', { countedCash: 29000 }, t);
  st = await call('POST', '/api/sync/now', {}, t);
  assert.equal(st.pending.shifts, 0);

  const rows = (await client.query('select count(*)::int n, sum(total)::int s from public.sales_orders where cafe_id = $1', [cafe])).rows[0];
  assert.deepEqual(rows, { n: 3, s: 9000 });
  const z = (await client.query('select z_number, counted_cash::int from public.z_reports where cafe_id = $1', [cafe])).rows;
  assert.deepEqual(z, [{ z_number: 1, counted_cash: 29000 }]);
  const live = (await client.query('select data from public.live_status where cafe_id = $1', [cafe])).rows[0].data;
  assert.equal(live.open_orders, 0);
  // secrets never come back through the settings API
  const settings = await call('GET', '/api/settings', undefined, t);
  assert.ok(!Object.keys(settings).some((k) => k.startsWith('sync.')));
  // revoked device is refused
  await client.query("update public.devices set revoked = true where cafe_id = $1", [cafe]);
  assert.equal(await app.syncer.run(), false);
  assert.match(app.syncer.lastError!, /non reconnue/);
  app.syncer.stop();
});
