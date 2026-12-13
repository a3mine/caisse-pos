/** 80 mm thermal ticket templates (HTML, printed silently by the desktop shell). */

export function money(m: number): string {
  const neg = m < 0;
  const v = Math.abs(m);
  const s = `${Math.floor(v / 1000)},${String(v % 1000).padStart(3, '0')}`;
  return (neg ? '-' : '') + s;
}

const esc = (s: unknown) =>
  String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

function frame(body: string) {
  return `<!doctype html><html><head><meta charset="utf-8"><style>
  @page { size: 80mm auto; margin: 0 }
  body { width: 72mm; margin: 0 auto; padding: 2mm 0 6mm; font: 12px/1.35 'Courier New', monospace; color: #000 }
  h1 { font-size: 16px; text-align: center; margin: 0 0 2px }
  h2 { font-size: 20px; text-align: center; margin: 4px 0 }
  .c { text-align: center } .r { text-align: right } .b { font-weight: bold } .big { font-size: 15px }
  table { width: 100%; border-collapse: collapse } td { vertical-align: top; padding: 1px 0 }
  hr { border: 0; border-top: 1px dashed #000; margin: 4px 0 }
  .note { padding-left: 10px; font-style: italic }
  .strike { text-decoration: line-through }
  </style></head><body>${body}</body></html>`;
}

export interface Shop { name: string; address?: string; phone?: string; taxId?: string; footer?: string }

function header(shop: Shop) {
  return `<h1>${esc(shop.name)}</h1>
  ${shop.address ? `<div class="c">${esc(shop.address)}</div>` : ''}
  ${shop.phone ? `<div class="c">Tél : ${esc(shop.phone)}</div>` : ''}
  ${shop.taxId ? `<div class="c">MF : ${esc(shop.taxId)}</div>` : ''}<hr>`;
}

const dt = (iso: string) => new Date(iso).toLocaleString('fr-TN', { dateStyle: 'short', timeStyle: 'short' });

export interface TicketLine { name: string; qty: number; unit_price: number; vat_rate: number; note?: string | null }

export function kitchenTicket(o: {
  station: string; number: number; table?: string | null; waiter: string; at: string;
  lines: { name: string; qty: number; note?: string | null }[]; cancelled?: boolean;
}) {
  return frame(`
  <h2>${o.cancelled ? '*** ANNULATION ***' : esc(o.station.toUpperCase())}</h2>
  <div class="big b c">${o.table ? `Table ${esc(o.table)}` : 'À EMPORTER'} · N° ${o.number}</div>
  <div class="c">${esc(o.waiter)} · ${dt(o.at)}</div><hr>
  <table>${o.lines
    .map((l) => `<tr><td class="big b" style="width:12mm">${l.qty}×</td><td class="big b">${esc(l.name)}</td></tr>
      ${l.note ? `<tr><td></td><td class="note">→ ${esc(l.note)}</td></tr>` : ''}`)
    .join('')}</table>`);
}

function vatBreakdown(lines: TicketLine[], discount: number) {
  const gross = lines.reduce((s, l) => s + l.qty * l.unit_price, 0);
  const byRate = new Map<number, number>();
  for (const l of lines) byRate.set(l.vat_rate, (byRate.get(l.vat_rate) ?? 0) + l.qty * l.unit_price);
  const rows: string[] = [];
  for (const [rate, ttc0] of byRate) {
    // Spread the discount proportionally, then extract VAT from TTC prices.
    const ttc = gross ? Math.round(ttc0 - (discount * ttc0) / gross) : 0;
    const ht = Math.round(ttc / (1 + rate / 100));
    rows.push(`<tr><td>TVA ${rate}%</td><td class="r">HT ${money(ht)}</td><td class="r">${money(ttc - ht)}</td></tr>`);
  }
  return `<table>${rows.join('')}</table>`;
}

export function receipt(o: {
  shop: Shop; title: string; number: number; table?: string | null; waiter: string; at: string;
  lines: TicketLine[]; discount: number; stamp: number;
  payments?: { method: string; amount: number }[]; tendered?: number; change?: number;
}) {
  const sub = o.lines.reduce((s, l) => s + l.qty * l.unit_price, 0);
  const total = sub - o.discount + o.stamp;
  const labels: Record<string, string> = { especes: 'Espèces', carte: 'Carte', ardoise: 'Ardoise' };
  return frame(`${header(o.shop)}
  <div class="b c">${esc(o.title)} N° ${o.number}</div>
  <div class="c">${o.table ? `Table ${esc(o.table)} · ` : ''}${esc(o.waiter)} · ${dt(o.at)}</div><hr>
  <table>${o.lines
    .map((l) => `<tr><td>${l.qty} ${esc(l.name)}</td><td class="r">${money(l.qty * l.unit_price)}</td></tr>`)
    .join('')}</table><hr>
  <table>
    ${o.discount ? `<tr><td>Sous-total</td><td class="r">${money(sub)}</td></tr><tr><td>Remise</td><td class="r">-${money(o.discount)}</td></tr>` : ''}
    ${o.stamp ? `<tr><td>Timbre fiscal</td><td class="r">${money(o.stamp)}</td></tr>` : ''}
    <tr class="big b"><td>TOTAL DT</td><td class="r">${money(total)}</td></tr>
  </table>
  ${o.payments?.length ? `<hr><table>${o.payments.map((p) => `<tr><td>${labels[p.method] ?? p.method}</td><td class="r">${money(p.amount)}</td></tr>`).join('')}
    ${o.tendered ? `<tr><td>Reçu</td><td class="r">${money(o.tendered)}</td></tr><tr class="b"><td>Rendu</td><td class="r">${money(o.change ?? 0)}</td></tr>` : ''}</table>` : ''}
  <hr>${vatBreakdown(o.lines, o.discount)}
  ${o.shop.footer ? `<hr><div class="c">${esc(o.shop.footer)}</div>` : ''}`);
}

export function zTicket(shop: Shop, z: ZTotals, label: 'X' | 'Z') {
  const row = (k: string, v: string) => `<tr><td>${k}</td><td class="r">${v}</td></tr>`;
  return frame(`${header(shop)}
  <h2>${label === 'Z' ? `RAPPORT Z N° ${z.zNumber ?? ''}` : 'RAPPORT X (lecture)'}</h2>
  <div class="c">Ouverture : ${dt(z.openedAt)} (${esc(z.openedBy)})</div>
  ${z.closedAt ? `<div class="c">Clôture : ${dt(z.closedAt)} (${esc(z.closedBy ?? '')})</div>` : ''}<hr>
  <table>
    ${row('Tickets', String(z.orders))}
    ${row('Ventes brutes', money(z.gross))}
    ${row('Remises', '-' + money(z.discounts))}
    ${row('Timbres fiscaux', money(z.stamps))}
    <tr class="b">${`<td>CHIFFRE D’AFFAIRES</td><td class="r">${money(z.net)}</td>`}</tr>
  </table><hr>
  <div class="b">Encaissements</div>
  <table>
    ${row('Espèces', money(z.byMethod.especes))}
    ${row('Carte', money(z.byMethod.carte))}
    ${row('Ardoise (crédit)', money(z.byMethod.ardoise))}
    ${row('Règlements ardoise', money(z.settlements))}
  </table><hr>
  <div class="b">Caisse espèces</div>
  <table>
    ${row('Fond de caisse', money(z.openingCash))}
    ${row('Attendu', money(z.expectedCash))}
    ${z.countedCash != null ? row('Compté', money(z.countedCash)) + `<tr class="b"><td>Écart</td><td class="r">${money(z.countedCash - z.expectedCash)}</td></tr>` : ''}
  </table><hr>
  <table>
    ${row('Articles annulés', `${z.cancelledLines} (${money(z.cancelledValue)})`)}
    ${row('Commandes annulées', String(z.cancelledOrders))}
  </table><hr>
  <div class="b">Par serveur</div>
  <table>${z.byWaiter.map((w) => row(esc(w.name), money(w.total))).join('')}</table><hr>
  <div class="b">TVA</div>
  <table>${z.vat.map((v) => `<tr><td>${v.rate}%</td><td class="r">HT ${money(v.ht)}</td><td class="r">${money(v.tva)}</td></tr>`).join('')}</table>`);
}

export interface ZTotals {
  zNumber?: number | null; openedAt: string; openedBy: string; closedAt?: string | null; closedBy?: string | null;
  orders: number; gross: number; discounts: number; stamps: number; net: number;
  byMethod: { especes: number; carte: number; ardoise: number }; settlements: number; settlementsCash: number;
  openingCash: number; expectedCash: number; countedCash?: number | null;
  cancelledLines: number; cancelledValue: number; cancelledOrders: number;
  byWaiter: { name: string; total: number }[];
  vat: { rate: number; ht: number; tva: number }[];
}
