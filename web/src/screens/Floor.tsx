import { useEffect } from 'react';
import { fmt, get, post } from '../api';
import type { Session } from '../App';
import { useAsync, useToast } from '../ui';

const since = (iso: string) => { const m = Math.round((Date.now() - Date.parse(iso)) / 60000); return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${m % 60}`; };

export function Floor({ s, onOpen }: { s: Session; onOpen: (id: number) => void }) {
  const toast = useToast();
  const { data, reload } = useAsync(() => get('/api/tables'), []);
  useEffect(() => { const t = setInterval(reload, 15000); return () => clearInterval(t); }, [reload]);

  const open = async (tableId: number | null) => {
    try { const o = await post('/api/orders', { tableId }); onOpen(o.id); } catch (e: any) { toast(e.message, true); }
  };
  if (!data) return <div className="empty">Chargement…</div>;
  const zones = [...new Set<string>(data.tables.map((t: any) => t.zone))];
  return (
    <div className="floor">
      <div className="page">
        {!s.shift && <div className="card" style={{ marginBottom: 16, borderColor: '#f0c79e', background: '#fff6ec' }}>
          <b>La caisse est fermée.</b> {s.can('caisse.session') ? 'Ouvrez-la dans l’onglet Caisse pour prendre des commandes.' : 'Demandez au caissier de l’ouvrir.'}
        </div>}
        {zones.map((z) => (
          <section key={z} className="zone">
            <h2>{z}</h2>
            <div className="tables">
              {data.tables.filter((t: any) => t.zone === z).map((t: any) => {
                const o = t.order;
                const other = o && !o.mine;
                return (
                  <button key={t.id} className={`table ${o ? 'busy' : ''} ${other ? 'other' : ''}`} disabled={!!other || !s.shift}
                    onClick={() => (o ? onOpen(o.id) : open(t.id))}>
                    <b>{t.name}</b>
                    {o ? <><span className="amt num">{fmt(o.total)}</span><small>{o.waiter_name} · {since(o.created_at)}</small></> : <small>Libre</small>}
                  </button>
                );
              })}
            </div>
          </section>
        ))}
      </div>
      <aside className="side">
        <div className="head col">
          <button className="btn primary big" disabled={!s.shift} onClick={() => open(null)}>+ À emporter</button>
        </div>
        <div className="scroll">
          {data.takeaway.length === 0 && <p className="muted" style={{ padding: 16 }}>Aucune commande à emporter en cours.</p>}
          {data.takeaway.map((o: any) => (
            <button key={o.id} className="list-item" onClick={() => onOpen(o.id)}>
              <span><b>N° {o.number}</b><br /><small className="muted">{o.waiter_name} · {since(o.created_at)}</small></span>
              <b className="num">{fmt(o.total)}</b>
            </button>
          ))}
        </div>
      </aside>
    </div>
  );
}
