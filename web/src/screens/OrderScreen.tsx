import { useEffect, useMemo, useState } from 'react';
import { fmt, get, getSetting, parseDT, patch, post, printTicket } from '../api';
import type { Session } from '../App';
import { AmountPad, Modal, Money, useAsync, useToast } from '../ui';

const printAll = async (tickets: { station: string; html: string }[]) => {
  for (const t of tickets) await printTicket(t.html, t.station as any);
};

export function OrderScreen({ s, orderId, onClose }: { s: Session; orderId: number; onClose: () => void }) {
  const toast = useToast();
  const menu = useAsync(() => get('/api/menu'), []);
  const [order, setOrder] = useState<any>(null);
  const [cat, setCat] = useState<number | null>(null);
  const [sel, setSel] = useState<number | null>(null);
  const [dialog, setDialog] = useState<null | 'pay' | 'note' | 'cancelLine' | 'discount' | 'transfer' | 'cancelOrder' | 'leave'>(null);

  useEffect(() => { get(`/api/orders/${orderId}`).then(setOrder, (e) => { toast(e.message, true); onClose(); }); }, [orderId]); // eslint-disable-line
  useEffect(() => { if (menu.data && cat == null) setCat(menu.data.categories[0]?.id ?? null); }, [menu.data, cat]);

  const run = async (f: () => Promise<any>) => {
    try { return await f(); } catch (e: any) { if (e.message !== 'Action annulée') toast(e.message, true); }
  };
  const add = (productId: number) => run(async () => setOrder(await post(`/api/orders/${orderId}/lines`, { productId })));
  const setQty = (lineId: number, qty: number) => run(async () => { setOrder(await patch(`/api/orders/${orderId}/lines/${lineId}`, { qty })); if (qty === 0) setSel(null); });
  const send = async () => {
    const r = await run(() => post(`/api/orders/${orderId}/send`));
    if (!r) return false;
    setOrder(r.order);
    if (r.tickets.length) { await printAll(r.tickets); toast('Envoyé au bar / cuisine'); }
    return true;
  };

  const lines: any[] = order?.lines ?? [];
  const unsent = lines.filter((l) => !l.sent_at && !l.cancelled_at);
  const line = lines.find((l) => l.id === sel);
  const products = useMemo(() => (menu.data?.products ?? []).filter((p: any) => p.category_id === cat), [menu.data, cat]);
  const catColor = (id: number) => menu.data?.categories.find((c: any) => c.id === id)?.color;

  const leave = () => (unsent.length ? setDialog('leave') : onClose());

  if (!order || !menu.data) return <div className="empty">Chargement…</div>;
  const t = order.totals;
  return (
    <div className="order">
      <div className="menu">
        <div className="cats">
          {menu.data.categories.map((c: any) => (
            <button key={c.id} className={`cat ${cat === c.id ? 'on' : ''}`} style={cat === c.id ? { background: c.color } : { borderBottomColor: c.color }} onClick={() => setCat(c.id)}>{c.name}</button>
          ))}
        </div>
        <div className="products">
          {products.map((p: any) => (
            <button key={p.id} className="product" style={{ ['--c' as any]: catColor(p.category_id) }} onClick={() => add(p.id)}>
              <span className="n">{p.name}</span><span className="p num">{fmt(p.price)}</span>
            </button>
          ))}
        </div>
      </div>

      <div className="ticket">
        <div className="head">
          <button className="btn small" onClick={leave}>← Salle</button>
          <div className="grow" style={{ textAlign: 'right' }}>
            <b style={{ fontSize: '1.2rem' }}>{order.table_name ? `Table ${order.table_name}` : 'À emporter'}</b><br />
            <small className="muted">N° {order.number} · {order.waiter_name}</small>
          </div>
        </div>
        <div className="lines">
          {lines.length === 0 && <p className="muted" style={{ padding: 16 }}>Touchez un article pour l’ajouter.</p>}
          {lines.map((l) => (
            <div key={l.id}>
              <button className={`line ${sel === l.id ? 'sel' : ''} ${l.sent_at ? 'sent' : ''} ${l.cancelled_at ? 'cancel' : ''}`} onClick={() => !l.cancelled_at && setSel(sel === l.id ? null : l.id)}>
                <span><span className="q">{l.qty}×</span><span className="nm">{l.name}</span></span>
                <b className="num">{fmt(l.qty * l.unit_price)}</b>
                {l.note && <span className="note">→ {l.note}</span>}
                {l.cancelled_at && <span className="note" style={{ color: 'var(--danger)' }}>Annulé : {l.cancel_reason}</span>}
              </button>
              {sel === l.id && line && (
                <div className="line-tools">
                  {!l.sent_at ? (<>
                    <button className="btn small" onClick={() => setQty(l.id, l.qty - 1)}>−</button>
                    <button className="btn small" onClick={() => setQty(l.id, l.qty + 1)}>+</button>
                    <button className="btn small" onClick={() => setDialog('note')}>Note</button>
                    <button className="btn small danger" onClick={() => setQty(l.id, 0)}>Retirer</button>
                  </>) : (
                    <button className="btn small danger" onClick={() => setDialog('cancelLine')}>Annuler l’article…</button>
                  )}
                </div>
              )}
            </div>
          ))}
        </div>
        <div className="totals">
          {(t.discount > 0 || t.paid > 0 || t.stamp > 0) && <>
            <div className="s"><span>Sous-total</span><Money v={t.subtotal} /></div>
            {t.discount > 0 && <div className="s"><span>Remise</span><span>-<Money v={t.discount} /></span></div>}
            {t.stamp > 0 && <div className="s"><span>Timbre</span><Money v={t.stamp} /></div>}
            {t.paid > 0 && <div className="s"><span>Déjà payé</span><Money v={t.paid} /></div>}
          </>}
          <div className="t"><span>{t.paid > 0 ? 'Reste' : 'Total'}</span><Money v={t.remaining} /></div>
          <div className="actions">
            <button className="btn" disabled={!unsent.length} onClick={send}>Envoyer {unsent.length ? `(${unsent.reduce((a, l) => a + l.qty, 0)})` : ''}</button>
            <button className="btn" disabled={!t.subtotal} onClick={() => run(async () => printTicket(await get(`/api/orders/${orderId}/bill`)))}>Addition</button>
            <button className="btn small" disabled={!t.subtotal} onClick={() => setDialog('discount')}>Remise</button>
            <button className="btn small" disabled={!s.can('commandes.transferer')} onClick={() => setDialog('transfer')}>Transférer</button>
            <button className="btn small danger" onClick={() => setDialog('cancelOrder')}>Annuler commande</button>
            {s.can('paiements.encaisser') ? (
              <button className="btn primary big" style={{ gridColumn: '1 / -1' }} disabled={!t.subtotal} onClick={async () => { if (!unsent.length || (await send())) setDialog('pay'); }}>Encaisser <Money v={t.remaining} /></button>
            ) : (
              <button className="btn dark big" style={{ gridColumn: '1 / -1' }} onClick={async () => { if (await send()) onClose(); }}>Envoyer et fermer</button>
            )}
          </div>
        </div>
      </div>

      {dialog === 'pay' && <PayDialog s={s} order={order} onClose={() => setDialog(null)} onPaid={(o, done) => { if (o) setOrder(o); if (done) { setDialog(null); onClose(); } }} />}
      {dialog === 'note' && line && <TextDialog title={`Note pour ${line.name}`} initial={line.note ?? ''} chips={['Sans sucre', 'Peu de sucre', 'Bien chaud', 'Glaçons', 'Sans glaçons', 'À part', 'Sans piment']}
        onClose={() => setDialog(null)} onSubmit={(note) => run(async () => { setOrder(await patch(`/api/orders/${orderId}/lines/${line.id}`, { note: note || null })); setDialog(null); })} />}
      {dialog === 'cancelLine' && line && <TextDialog title={`Annuler ${line.qty}× ${line.name}`} label="Motif (obligatoire)" chips={['Erreur de saisie', 'Client a changé d’avis', 'Produit indisponible', 'Article raté']} danger
        onClose={() => setDialog(null)} onSubmit={(reason) => run(async () => { const r = await post(`/api/orders/${orderId}/lines/${line.id}/cancel`, { reason }); setOrder(r.order); setSel(null); setDialog(null); await printAll(r.tickets); toast('Article annulé'); })} />}
      {dialog === 'cancelOrder' && <TextDialog title="Annuler toute la commande" label="Motif (obligatoire)" chips={['Client parti', 'Erreur de table', 'Commande en double']} danger
        onClose={() => setDialog(null)} onSubmit={(reason) => run(async () => { await post(`/api/orders/${orderId}/cancel`, { reason }); toast('Commande annulée'); onClose(); })} />}
      {dialog === 'discount' && <DiscountDialog subtotal={t.subtotal} onClose={() => setDialog(null)} onSubmit={(b) => run(async () => { setOrder(await post(`/api/orders/${orderId}/discount`, b)); setDialog(null); })} />}
      {dialog === 'transfer' && <TransferDialog current={order.table_id} onClose={() => setDialog(null)} onSubmit={(tableId) => run(async () => { const o = await post(`/api/orders/${orderId}/transfer`, { tableId }); toast(o.id !== orderId ? 'Tables fusionnées' : 'Table transférée'); onClose(); })} />}
      {dialog === 'leave' && (
        <Modal title="Articles non envoyés" onClose={() => setDialog(null)}>
          <p style={{ margin: 0 }}>{unsent.length} article(s) n’ont pas encore été envoyés au bar ou à la cuisine.</p>
          <button className="btn primary big" onClick={async () => { if (await send()) onClose(); }}>Envoyer et retourner à la salle</button>
          <button className="btn" onClick={onClose}>Garder sans envoyer</button>
        </Modal>
      )}
    </div>
  );
}

function TextDialog({ title, label = 'Texte', initial = '', chips = [], danger, onClose, onSubmit }: { title: string; label?: string; initial?: string; chips?: string[]; danger?: boolean; onClose: () => void; onSubmit: (v: string) => void }) {
  const [v, setV] = useState(initial);
  return (
    <Modal title={title} onClose={onClose}>
      <div className="chips">{chips.map((c) => <button key={c} className={`chip ${v === c ? 'on' : ''}`} onClick={() => setV(c)}>{c}</button>)}</div>
      <label className="field">{label}<input autoFocus value={v} maxLength={120} onChange={(e) => setV(e.target.value)} /></label>
      <button className={`btn big ${danger ? 'danger' : 'primary'}`} disabled={danger && v.trim().length < 2} onClick={() => onSubmit(v.trim())}>Valider</button>
    </Modal>
  );
}

function DiscountDialog({ subtotal, onClose, onSubmit }: { subtotal: number; onClose: () => void; onSubmit: (b: any) => void }) {
  const [mode, setMode] = useState<'percent' | 'amount'>('percent');
  const [v, setV] = useState('');
  const [reason, setReason] = useState('');
  const amount = mode === 'percent' ? Math.round((subtotal * (Number(v.replace(',', '.')) || 0)) / 100) : parseDT(v) || 0;
  return (
    <Modal title="Remise" onClose={onClose}>
      <div className="chips">
        <button className={`chip ${mode === 'percent' ? 'on' : ''}`} onClick={() => { setMode('percent'); setV(''); }}>En %</button>
        <button className={`chip ${mode === 'amount' ? 'on' : ''}`} onClick={() => { setMode('amount'); setV(''); }}>En DT</button>
        {mode === 'percent' && ['5', '10', '20', '50', '100'].map((p) => <button key={p} className="chip" onClick={() => setV(p)}>{p} %</button>)}
      </div>
      <div className="amount-display num">{v || '0'} {mode === 'percent' ? '%' : 'DT'} <small className="muted" style={{ fontSize: '1rem' }}>= -{fmt(Math.min(amount, subtotal))}</small></div>
      <AmountPad value={v} onChange={setV} />
      <div className="chips">{['Client fidèle', 'Offert maison', 'Geste commercial', 'Personnel'].map((c) => <button key={c} className={`chip ${reason === c ? 'on' : ''}`} onClick={() => setReason(c)}>{c}</button>)}</div>
      <label className="field">Motif (obligatoire)<input value={reason} onChange={(e) => setReason(e.target.value)} /></label>
      <button className="btn primary big" disabled={reason.trim().length < 2} onClick={() => onSubmit(mode === 'percent' ? { percent: Number(v.replace(',', '.')) || 0, reason } : { amount, reason })}>Appliquer</button>
    </Modal>
  );
}

function TransferDialog({ current, onClose, onSubmit }: { current: number | null; onClose: () => void; onSubmit: (tableId: number) => void }) {
  const { data } = useAsync(() => get('/api/tables'), []);
  return (
    <Modal title="Transférer vers…" onClose={onClose} wide>
      <p className="muted" style={{ margin: 0 }}>Une table occupée : les deux commandes sont fusionnées.</p>
      <div className="tables">
        {data?.tables.filter((t: any) => t.id !== current).map((t: any) => (
          <button key={t.id} className={`table ${t.order ? 'busy' : ''}`} disabled={t.order && !t.order.mine} onClick={() => onSubmit(t.id)}>
            <b>{t.name}</b><small>{t.order ? `${fmt(t.order.total)} · ${t.order.waiter_name}` : t.zone}</small>
          </button>
        ))}
      </div>
    </Modal>
  );
}

function PayDialog({ s, order, onClose, onPaid }: { s: Session; order: any; onClose: () => void; onPaid: (o: any, done: boolean) => void }) {
  const toast = useToast();
  const remaining = order.totals.remaining;
  const [method, setMethod] = useState<'especes' | 'carte' | 'ardoise'>('especes');
  const [amount, setAmount] = useState(fmt(remaining).replace(/\s/g, ''));
  const [tendered, setTendered] = useState('');
  const [customer, setCustomer] = useState<number | null>(null);
  const [printReceipt, setPrintReceipt] = useState(true);
  const [busy, setBusy] = useState(false);
  const [change, setChange] = useState<number | null>(null);
  const customers = useAsync(() => (method === 'ardoise' ? get('/api/customers') : Promise.resolve([])), [method]);

  const amt = parseDT(amount);
  const tend = parseDT(tendered);
  const notes = [5, 10, 20, 50].map((d) => d * 1000).filter((n) => n >= amt).slice(0, 3);

  const pay = async () => {
    setBusy(true);
    try {
      const r = await post(`/api/orders/${order.id}/pay`, {
        payments: [{ method, amount: amt, ...(method === 'ardoise' ? { customerId: customer } : {}) }],
        ...(method === 'especes' && tend > amt ? { tendered: tend } : {}),
      });
      if (r.paid && r.receipt && printReceipt) await printTicket(r.receipt);
      if (r.paid) return r.change > 0 ? setChange(r.change) : finish();
      toast(`Paiement partiel enregistré. Reste ${fmt(r.order.totals.remaining)}`);
      onPaid(r.order, false);
      setAmount(fmt(r.order.totals.remaining).replace(/\s/g, ''));
      setTendered('');
    } catch (e: any) { toast(e.message, true); } finally { setBusy(false); }
  };
  const finish = () => {
    toast('Payé ✓');
    onPaid(null, true);
    if (getSetting('verrouillage.apres_paiement') === '1') s.logout();
  };

  if (change != null) return (
    <Modal title="Rendu monnaie">
      <div className="amount-display num" style={{ fontSize: '3.4rem', textAlign: 'center', color: 'var(--ok)' }}>{fmt(change)} DT</div>
      <button className="btn ok big" onClick={finish}>Terminé</button>
    </Modal>
  );

  return (
    <Modal title={`Encaisser · reste ${fmt(remaining)} DT`} onClose={onClose} wide>
      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 16 }}>
        <div className="col">
          <div className="chips">
            {([['especes', 'Espèces'], ['carte', 'Carte'], ['ardoise', 'Ardoise']] as const).map(([k, l]) => (
              <button key={k} className={`chip ${method === k ? 'on' : ''}`} style={{ minHeight: 56, flex: 1 }} onClick={() => setMethod(k)}>{l}</button>
            ))}
          </div>
          <label className="field">Montant payé<div className="amount-display num">{amount || '0'} DT</div></label>
          {amt < remaining && amt > 0 && <small className="muted">Paiement partiel : il restera {fmt(remaining - amt)} DT.</small>}
          {method === 'especes' && (<>
            <label className="field">Le client donne
              <div className="chips">
                <button className={`chip ${tendered === amount ? 'on' : ''}`} onClick={() => setTendered(amount)}>Exact</button>
                {notes.map((n) => <button key={n} className={`chip ${tend === n ? 'on' : ''}`} onClick={() => setTendered(String(n / 1000))}>{n / 1000} DT</button>)}
                <input placeholder="Autre" inputMode="decimal" style={{ width: 100, minHeight: 44, borderRadius: 99, border: '1px solid var(--line)', padding: '0 14px' }} value={notes.some((n) => n === tend) || tendered === amount ? '' : tendered} onChange={(e) => setTendered(e.target.value)} />
              </div>
            </label>
            {tend > amt && <div className="s row" style={{ fontSize: '1.3rem', fontWeight: 700, color: 'var(--ok)' }}>À rendre : {fmt(tend - amt)} DT</div>}
          </>)}
          {method === 'ardoise' && (
            <div className="chips">
              {(customers.data as any[] ?? []).map((c) => <button key={c.id} className={`chip ${customer === c.id ? 'on' : ''}`} onClick={() => setCustomer(c.id)}>{c.name} <small style={{ opacity: .7 }}>({fmt(c.balance)})</small></button>)}
              <NewCustomerButton onCreated={(c) => { customers.reload(); setCustomer(c.id); }} />
            </div>
          )}
          <label className="row"><input type="checkbox" checked={printReceipt} onChange={(e) => setPrintReceipt(e.target.checked)} style={{ width: 22, height: 22 }} /> Imprimer le ticket</label>
        </div>
        <div className="col">
          <AmountPad value={amount} onChange={setAmount} />
          <button className="btn ok big" disabled={busy || !(amt > 0) || amt > remaining || (method === 'ardoise' && !customer)} onClick={pay}>Valider {Number.isFinite(amt) ? fmt(amt) : ''} DT</button>
        </div>
      </div>
    </Modal>
  );
}

function NewCustomerButton({ onCreated }: { onCreated: (c: any) => void }) {
  const toast = useToast();
  const [open, setOpen] = useState(false);
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  if (!open) return <button className="chip" onClick={() => setOpen(true)}>+ Nouveau client</button>;
  return (
    <div className="row wrap">
      <input placeholder="Nom" value={name} onChange={(e) => setName(e.target.value)} style={{ minHeight: 44, borderRadius: 10, border: '1px solid var(--line)', padding: '0 12px' }} />
      <input placeholder="Téléphone" value={phone} onChange={(e) => setPhone(e.target.value)} style={{ minHeight: 44, borderRadius: 10, border: '1px solid var(--line)', padding: '0 12px', width: 130 }} />
      <button className="btn small primary" disabled={!name.trim()} onClick={async () => { try { onCreated(await post('/api/customers', { name, phone })); setOpen(false); } catch (e: any) { toast(e.message, true); } }}>Ajouter</button>
    </div>
  );
}
