// Screenshots of the owner stats site with a mocked Supabase (sample data). Usage: node tests/dashboard-shots.mjs /tmp/dshots
import { chromium } from 'playwright-core';
import { createServer } from 'node:http';
import { readFileSync, existsSync } from 'node:fs';
import { join, extname } from 'node:path';
const out = process.argv[2];
const root = 'dist/dashboard';
const srv = createServer((req, res) => {
  const p = join(root, req.url === '/' ? 'index.html' : req.url.split('?')[0]);
  if (!existsSync(p)) { res.writeHead(404); return res.end(); }
  res.writeHead(200, { 'content-type': { '.js': 'text/javascript', '.css': 'text/css', '.html': 'text/html' }[extname(p)] ?? 'application/octet-stream' });
  res.end(readFileSync(p));
}).listen(5055);
const cafe = 'c0ffee00-0000-0000-0000-000000000001';
const days = Array.from({ length: 7 }, (_, i) => { const d = new Date(); d.setDate(d.getDate() - 6 + i); return { day: d.toISOString().slice(0, 10), orders: 60 + i * 7, total: 380000 + i * 41000 + (i % 2) * 52000 }; });
const stats = {
  orders: 142, gross: 868500, discounts: 12500, net: 856000,
  by_day: days, by_hour: [7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22].map((h) => ({ hour: h, orders: 5 + (h % 5), total: 20000 + ((h * 37) % 11) * 9000 + (h >= 17 ? 40000 : 0) })),
  by_product: [['Express', 'Cafés', 210, 315000], ['Capucin', 'Cafés', 96, 172800], ['Thé aux pignons', 'Thés', 22, 110000], ['Chapati', 'Snack', 15, 90000], ['Citronnade', 'Boissons', 18, 63000], ['Eau 0,5 L', 'Boissons', 40, 40000]].map(([product, category, qty, total]) => ({ product, category, qty, total })),
  by_waiter: [{ waiter: 'Sami', orders: 71, total: 431000 }, { waiter: 'Nour', orders: 52, total: 309000 }, { waiter: 'Leila', orders: 19, total: 116000 }],
  by_method: [{ method: 'especes', total: 702000 }, { method: 'carte', total: 121000 }, { method: 'ardoise', total: 33000 }],
  cancellations: [{ product: 'Capucin', qty: 2, times: 2, total: 3600 }, { product: 'Chapati', qty: 1, times: 1, total: 6000 }],
};
const live = [{ updated_at: new Date().toISOString(), data: { shift: { opened_at: new Date(Date.now() - 5 * 3600e3).toISOString(), opened_by: 'Leila', orders: 41, net: 246500, expected_cash: 251000, cancelled_lines: 1, cancelled_value: 1800 }, open_orders: 4, open_total: 38700 } }];
const browser = await chromium.launch({ executablePath: '/usr/bin/google-chrome', args: ['--no-sandbox'] });
const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
const exp = Math.floor(Date.now() / 1000) + 3600;
const fakeJwt = ['e30', btoa(JSON.stringify({ sub: 'u1', exp, role: 'authenticated' })).replace(/=+$/, ''), 'x'].join('.');
await page.addInitScript(([t, e]) => localStorage.setItem('sb-x-auth-token', JSON.stringify({ access_token: t, refresh_token: 'r', expires_at: e, expires_in: 3600, token_type: 'bearer', user: { id: 'u1', email: 'ahmed@example.com', aud: 'authenticated' } })), [fakeJwt, exp]);
await page.route('https://x.supabase.co/**', (route) => {
  const u = route.request().url();
  const json = (b) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(b) });
  if (u.includes('/rest/v1/cafes')) return json([{ id: cafe, name: 'Café Prestige' }]);
  if (u.includes('/rest/v1/live_status')) return json(live);
  if (u.includes('/rpc/cafe_stats')) return json(stats);
  if (u.includes('/rest/v1/devices')) return json([{ id: 'd1', name: 'Caisse comptoir', revoked: false, created_at: new Date().toISOString(), last_seen: new Date(Date.now() - 60e3).toISOString() }]);
  if (u.includes('/rest/v1/z_reports')) return json(days.slice(0, 6).reverse().map((d, i) => ({ uuid: 'z' + i, z_number: 40 - i, closed_at: d.day + 'T23:10:00Z', closed_by: 'Leila', opening_cash: 50000, expected_cash: 300000 + i * 1000, counted_cash: 300000 + i * 1000 - (i === 2 ? 1500 : 0), totals: { net: d.total, orders: d.orders, byMethod: { especes: d.total - 60000, carte: 50000, ardoise: 10000 }, discounts: 2000, cancelledLines: 1, cancelledValue: 1800 } })));
  return json({});
});
await page.goto('http://127.0.0.1:5055/');
await page.waitForSelector('.hero');
await page.locator('.chip', { hasText: '7 jours' }).click();
await page.waitForTimeout(500);
await page.screenshot({ path: `${out}/stats.png`, fullPage: true });
await page.setViewportSize({ width: 390, height: 844 });
await page.screenshot({ path: `${out}/stats-mobile.png` });
await page.setViewportSize({ width: 1280, height: 900 });
await page.getByRole('button', { name: 'Caisses' }).click(); await page.waitForTimeout(300);
await page.screenshot({ path: `${out}/caisses.png` });
await browser.close(); srv.close();
