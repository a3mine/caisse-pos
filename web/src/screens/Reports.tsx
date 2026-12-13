import { useState } from 'react';
import { get, printTicket } from '../api';
import { Money, useAsync } from '../ui';

const day = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const labels: Record<string, string> = { especes: 'Espèces', carte: 'Carte', ardoise: 'Ardoise' };

export function Reports() {
  const today = new Date();
  const [range, setRange] = useState({ from: day(today), to: day(today) });
  const [view, setView] = useState<'ventes' | 'z'>('ventes');
  const r = useAsync(() => get(`/api/reports?from=${range.from}&to=${range.to}`), [range.from, range.to]);
  const zs = useAsync(() => (view === 'z' ? get('/api/shifts') : Promise.resolve(null)), [view]);
  const preset = (days: number) => { const f = new Date(); f.setDate(f.getDate() - days); setRange({ from: day(f), to: day(today) }); };
  const d = r.data;
  const maxP = Math.max(1, ...(d?.byProduct ?? []).map((p: any) => p.total));
  const maxH = Math.max(1, ...(d?.byHour ?? []).map((h: any) => h.total));
  return (
    <div className="page col" style={{ gap: 16 }}>
      <div className="subnav">
        <button className={`chip ${view === 'ventes' ? 'on' : ''}`} onClick={() => setView('ventes')}>Ventes</button>
        <button className={`chip ${view === 'z' ? 'on' : ''}`} onClick={() => setView('z')}>Historique des Z</button>
      </div>
      {view === 'z' ? (
        <div className="card">
          <table className="data">
            <thead><tr><th>Z</th><th>Ouverture</th><th>Clôture</th><th className="r">CA</th><th className="r">Écart</th><th></th></tr></thead>
            <tbody>{(zs.data ?? []).map((s: any) => (
              <tr key={s.id}><td><b>{s.z_number ?? 'en cours'}</b></td><td>{new Date(s.opened_at).toLocaleString('fr-FR')}</td><td>{s.closed_at ? new Date(s.closed_at).toLocaleString('fr-FR') : '—'}</td>
                <td className="r">{s.z_totals && <Money v={s.z_totals.net} />}</td>
                <td className="r" style={{ color: s.z_totals && s.counted_cash !== s.expected_cash ? 'var(--danger)' : undefined }}>{s.z_totals && <Money v={s.counted_cash - s.expected_cash} />}</td>
                <td className="r">{s.z_totals && <button className="btn small" onClick={async () => printTicket(await get(`/api/shifts/${s.id}/z`))}>Réimprimer</button>}</td></tr>
            ))}</tbody>
          </table>
        </div>
      ) : (<>
        <div className="row wrap">
          <button className="chip" onClick={() => preset(0)}>Aujourd’hui</button>
          <button className="chip" onClick={() => preset(6)}>7 jours</button>
          <button className="chip" onClick={() => preset(29)}>30 jours</button>
          <input type="date" value={range.from} onChange={(e) => setRange({ ...range, from: e.target.value })} style={{ minHeight: 44, borderRadius: 10, border: '1px solid var(--line)', padding: '0 10px' }} />
          <span>→</span>
          <input type="date" value={range.to} onChange={(e) => setRange({ ...range, to: e.target.value })} style={{ minHeight: 44, borderRadius: 10, border: '1px solid var(--line)', padding: '0 10px' }} />
        </div>
        {d && (<>
          <div className="kpis">
            <div className="kpi"><small>Chiffre d’affaires</small><div><Money v={d.net} /></div></div>
            <div className="kpi"><small>Tickets</small><div>{d.orders}</div></div>
            <div className="kpi"><small>Ticket moyen</small><div><Money v={d.average} /></div></div>
            <div className="kpi"><small>Remises</small><div><Money v={d.discounts} /></div></div>
            {d.byMethod.map((m: any) => <div key={m.method} className="kpi"><small>{labels[m.method]}</small><div><Money v={m.total} /></div></div>)}
          </div>
          <div style={{ display: 'grid', gridTemplateColumns: '1.3fr 1fr', gap: 16 }}>
            <div className="card">
              <h3 style={{ marginBottom: 8 }}>Articles</h3>
              <table className="data"><thead><tr><th>Article</th><th className="r">Qté</th><th className="r">Total</th><th style={{ width: '30%' }}></th></tr></thead>
                <tbody>{d.byProduct.map((p: any) => <tr key={p.name}><td>{p.name}</td><td className="r">{p.qty}</td><td className="r"><Money v={p.total} /></td><td><div className="bar" style={{ width: `${(p.total / maxP) * 100}%` }} /></td></tr>)}</tbody></table>
            </div>
            <div className="col">
              <div className="card">
                <h3 style={{ marginBottom: 8 }}>Serveurs</h3>
                <table className="data"><tbody>{d.byWaiter.map((w: any) => <tr key={w.name}><td>{w.name}</td><td className="r">{w.orders} tickets</td><td className="r"><Money v={w.total} /></td></tr>)}</tbody></table>
              </div>
              <div className="card">
                <h3 style={{ marginBottom: 8 }}>Par heure</h3>
                {d.byHour.map((h: any) => <div key={h.hour} className="row" style={{ marginBottom: 4 }}><span className="num" style={{ width: 40 }}>{h.hour}h</span><div className="grow"><div className="bar" style={{ width: `${(h.total / maxH) * 100}%` }} /></div><span className="num" style={{ width: 80, textAlign: 'right' }}><Money v={h.total} /></span></div>)}
              </div>
              {d.cancellations.length > 0 && <div className="card">
                <h3 style={{ marginBottom: 8 }}>Annulations</h3>
                <table className="data"><tbody>{d.cancellations.map((c: any, i: number) => <tr key={i}><td>{c.qty}× {c.name}<br /><small className="muted">{c.reason} · {c.by_name}</small></td><td className="r"><Money v={c.total} /></td></tr>)}</tbody></table>
              </div>}
            </div>
          </div>
        </>)}
      </>)}
    </div>
  );
}
