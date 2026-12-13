import { useState } from 'react';
import { fmt, get, parseDT, post, printTicket } from '../api';
import type { Session } from '../App';
import { AmountPad, Modal, Money, useAsync, useToast } from '../ui';

export function Caisse({ s }: { s: Session }) {
  const toast = useToast();
  const cur = useAsync(() => get('/api/shift/current'), [s.shift?.id]);
  const [dialog, setDialog] = useState<null | 'open' | 'close'>(null);
  const [value, setValue] = useState('');
  const [closed, setClosed] = useState<any>(null);

  const open = async () => {
    try { await post('/api/shift/open', { openingCash: parseDT(value) || 0 }); await s.refresh(); setDialog(null); setValue(''); toast('Caisse ouverte'); }
    catch (e: any) { toast(e.message, true); }
  };
  const close = async () => {
    try {
      const r = await post('/api/shift/close', { countedCash: parseDT(value) || 0 });
      await printTicket(r.ticket);
      setClosed(r.totals); setDialog(null); setValue(''); await s.refresh();
    } catch (e: any) { toast(e.message, true); }
  };

  const z = cur.data?.totals;
  return (
    <div className="page col" style={{ gap: 16, maxWidth: 1000 }}>
      {closed && (
        <div className="card" style={{ borderColor: '#b9dcc5', background: '#f1faf3' }}>
          <h2>Z N° {closed.zNumber} clôturé</h2>
          <p style={{ marginBottom: 0 }}>Chiffre d’affaires <b><Money v={closed.net} /> DT</b> · écart de caisse <b style={{ color: closed.countedCash - closed.expectedCash === 0 ? 'var(--ok)' : 'var(--danger)' }}><Money v={closed.countedCash - closed.expectedCash} /> DT</b>. Le rapport Z a été imprimé.</p>
        </div>
      )}
      {!cur.data?.shift ? (
        <div className="card col" style={{ alignItems: 'flex-start' }}>
          <h2>La caisse est fermée</h2>
          <p className="muted" style={{ margin: 0 }}>Ouvrez la caisse en indiquant le fond de caisse (la monnaie dans le tiroir).</p>
          <button className="btn primary big" onClick={() => setDialog('open')}>Ouvrir la caisse</button>
        </div>
      ) : z && (<>
        <div className="row"><h2 className="grow">Caisse ouverte depuis {new Date(z.openedAt).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' })} · {z.openedBy}</h2>
          <button className="btn" onClick={async () => printTicket(await get('/api/shift/current/x'))}>Imprimer X</button>
          <button className="btn dark" onClick={() => setDialog('close')}>Clôturer (Z)</button>
        </div>
        <div className="kpis">
          <div className="kpi"><small>Chiffre d’affaires</small><div><Money v={z.net} /></div></div>
          <div className="kpi"><small>Tickets</small><div>{z.orders}</div></div>
          <div className="kpi"><small>Espèces attendues</small><div><Money v={z.expectedCash} /></div></div>
          <div className="kpi"><small>Carte</small><div><Money v={z.byMethod.carte} /></div></div>
          <div className="kpi"><small>Ardoise</small><div><Money v={z.byMethod.ardoise} /></div></div>
          <div className="kpi"><small>Annulations</small><div>{z.cancelledLines} <small className="muted">(<Money v={z.cancelledValue} />)</small></div></div>
        </div>
        <div className="card">
          <h3 style={{ marginBottom: 8 }}>Par serveur</h3>
          <table className="data"><tbody>{z.byWaiter.map((w: any) => <tr key={w.name}><td>{w.name}</td><td className="r"><Money v={w.total} /></td></tr>)}</tbody></table>
        </div>
      </>)}

      {dialog && (
        <Modal title={dialog === 'open' ? 'Fond de caisse' : 'Clôture : comptez les espèces'} onClose={() => setDialog(null)}>
          {dialog === 'close' && <p className="muted" style={{ margin: 0 }}>Comptez tout l’argent du tiroir, fond de caisse compris. L’écart sera calculé et enregistré dans le rapport Z, qui ne pourra plus être modifié.</p>}
          <div className="amount-display num">{value || '0'} DT</div>
          <AmountPad value={value} onChange={setValue} />
          <button className="btn primary big" onClick={dialog === 'open' ? open : close}>{dialog === 'open' ? 'Ouvrir la caisse' : `Clôturer avec ${fmt(parseDT(value) || 0)} DT`}</button>
        </Modal>
      )}
    </div>
  );
}
