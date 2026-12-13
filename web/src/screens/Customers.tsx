import { useState } from 'react';
import { fmt, get, parseDT, post } from '../api';
import type { Session } from '../App';
import { AmountPad, Modal, Money, useAsync, useToast } from '../ui';

export function Customers({ s }: { s: Session }) {
  const toast = useToast();
  const { data, reload } = useAsync(() => get('/api/customers'), []);
  const [settle, setSettle] = useState<any>(null);
  const [value, setValue] = useState('');
  const [method, setMethod] = useState<'especes' | 'carte'>('especes');
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const total = (data ?? []).reduce((a: number, c: any) => a + c.balance, 0);
  return (
    <div className="page col" style={{ maxWidth: 900 }}>
      <div className="row"><h2 className="grow">Clients et ardoises</h2><span className="muted">Total dû : <b><Money v={total} /> DT</b></span></div>
      <div className="card row wrap">
        <input placeholder="Nom du client" value={name} onChange={(e) => setName(e.target.value)} className="grow" style={{ minHeight: 50, borderRadius: 10, border: '1px solid var(--line)', padding: '0 14px' }} />
        <input placeholder="Téléphone" value={phone} onChange={(e) => setPhone(e.target.value)} style={{ minHeight: 50, borderRadius: 10, border: '1px solid var(--line)', padding: '0 14px' }} />
        <button className="btn primary" disabled={!name.trim()} onClick={async () => { try { await post('/api/customers', { name, phone }); setName(''); setPhone(''); reload(); } catch (e: any) { toast(e.message, true); } }}>Ajouter</button>
      </div>
      <div className="card">
        <table className="data">
          <thead><tr><th>Client</th><th>Téléphone</th><th className="r">Doit</th><th></th></tr></thead>
          <tbody>{(data ?? []).map((c: any) => (
            <tr key={c.id}><td><b>{c.name}</b></td><td className="muted">{c.phone}</td><td className="r"><b><Money v={c.balance} /></b></td>
              <td className="r">{c.balance > 0 && s.can('paiements.encaisser') && <button className="btn small" disabled={!s.shift} onClick={() => { setSettle(c); setValue(fmt(c.balance).replace(/\s/g, '')); }}>Encaisser</button>}</td></tr>
          ))}</tbody>
        </table>
      </div>
      {settle && (
        <Modal title={`Règlement de ${settle.name}`} onClose={() => setSettle(null)}>
          <div className="chips">{(['especes', 'carte'] as const).map((m) => <button key={m} className={`chip ${method === m ? 'on' : ''}`} onClick={() => setMethod(m)}>{m === 'especes' ? 'Espèces' : 'Carte'}</button>)}</div>
          <div className="amount-display num">{value || '0'} DT</div>
          <AmountPad value={value} onChange={setValue} />
          <button className="btn ok big" onClick={async () => { try { await post(`/api/customers/${settle.id}/settle`, { amount: parseDT(value), method }); setSettle(null); reload(); toast('Règlement enregistré'); } catch (e: any) { toast(e.message, true); } }}>Valider</button>
        </Modal>
      )}
    </div>
  );
}
