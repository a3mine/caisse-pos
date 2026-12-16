import { useEffect, useState } from 'react';
import { api, fmt, get, parseDT, post, put } from '../api';
import type { Session } from '../App';
import { Modal, useAsync, useToast } from '../ui';

export function Admin({ s }: { s: Session }) {
  const sections = [
    s.can('menu.gerer') && ['menu', 'Menu et prix'],
    s.can('tables.gerer') && ['tables', 'Tables'],
    s.can('utilisateurs.gerer') && ['users', 'Utilisateurs'],
    s.can('utilisateurs.gerer') && ['roles', 'Rôles et droits'],
    s.can('parametres.gerer') && ['settings', 'Paramètres'],
    s.can('journal.voir') && ['audit', 'Journal'],
  ].filter(Boolean) as [string, string][];
  const [sec, setSec] = useState(sections[0]?.[0]);
  return (
    <div className="page">
      <div className="subnav">{sections.map(([k, l]) => <button key={k} className={`chip ${sec === k ? 'on' : ''}`} onClick={() => setSec(k)}>{l}</button>)}</div>
      {sec === 'menu' && <MenuAdmin />}
      {sec === 'tables' && <TablesAdmin />}
      {sec === 'users' && <UsersAdmin />}
      {sec === 'roles' && <RolesAdmin />}
      {sec === 'settings' && <SettingsAdmin s={s} />}
      {sec === 'audit' && <AuditLog />}
    </div>
  );
}

const inputStyle = { minHeight: 46, borderRadius: 10, border: '1px solid var(--line)', padding: '0 12px', background: '#fff' };

function MenuAdmin() {
  const toast = useToast();
  const { data, reload } = useAsync(() => get('/api/admin/menu'), []);
  const [cat, setCat] = useState<number | null>(null);
  const [edit, setEdit] = useState<any>(null);
  const [editCat, setEditCat] = useState<any>(null);
  useEffect(() => { if (data && cat == null) setCat(data.categories[0]?.id ?? null); }, [data, cat]);
  if (!data) return null;
  const save = async (url: string, id: number | undefined, body: any) => {
    try { await (id ? put(`${url}/${id}`, body) : post(url, body)); setEdit(null); setEditCat(null); reload(); toast('Enregistré'); } catch (e: any) { toast(e.message, true); }
  };
  return (
    <div style={{ display: 'grid', gridTemplateColumns: '280px 1fr', gap: 16 }}>
      <div className="card col" style={{ padding: 10 }}>
        {data.categories.map((c: any) => (
          <button key={c.id} className="list-item" style={{ borderLeft: `6px solid ${c.color}`, background: cat === c.id ? '#fbf0e2' : undefined, opacity: c.active ? 1 : .5 }} onClick={() => setCat(c.id)}>
            <span><b>{c.name}</b><br /><small className="muted">{c.station === 'aucun' ? 'Pas de bon' : `Bon ${c.station}`}</small></span>
            <span className="btn small ghost" onClick={(e) => { e.stopPropagation(); setEditCat(c); }}>✎</span>
          </button>
        ))}
        <button className="btn" onClick={() => setEditCat({ name: '', color: '#8a6d3b', station: 'bar', sort: data.categories.length, active: 1 })}>+ Catégorie</button>
      </div>
      <div className="card">
        <div className="row" style={{ marginBottom: 10 }}><h3 className="grow">Articles</h3><button className="btn primary small" disabled={!cat} onClick={() => setEdit({ category_id: cat, name: '', price: 0, vat_rate: 19, sort: 0, active: 1 })}>+ Article</button></div>
        <table className="data">
          <thead><tr><th>Article</th><th className="r">Prix (DT)</th><th className="r">TVA</th><th>État</th></tr></thead>
          <tbody>{data.products.filter((p: any) => p.category_id === cat).map((p: any) => (
            <tr key={p.id} className="click" onClick={() => setEdit(p)} style={{ opacity: p.active ? 1 : .5 }}><td><b>{p.name}</b></td><td className="r num">{fmt(p.price)}</td><td className="r">{p.vat_rate} %</td><td>{p.active ? 'En vente' : 'Masqué'}</td></tr>
          ))}</tbody>
        </table>
      </div>
      {edit && <ProductForm p={edit} categories={data.categories} onClose={() => setEdit(null)} onSave={(b) => save('/api/admin/products', edit.id, b)} />}
      {editCat && <CategoryForm c={editCat} onClose={() => setEditCat(null)} onSave={(b) => save('/api/admin/categories', editCat.id, b)} />}
    </div>
  );
}

function ProductForm({ p, categories, onClose, onSave }: { p: any; categories: any[]; onClose: () => void; onSave: (b: any) => void }) {
  const [f, setF] = useState({ name: p.name, price: p.id ? fmt(p.price).replace(/\s/g, '') : '', categoryId: p.category_id, vatRate: p.vat_rate, active: !!p.active, sort: p.sort });
  const price = parseDT(f.price);
  return (
    <Modal title={p.id ? 'Modifier l’article' : 'Nouvel article'} onClose={onClose}>
      <label className="field">Nom<input value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></label>
      <div className="row">
        <label className="field grow">Prix (DT)<input inputMode="decimal" value={f.price} placeholder="2,500" onChange={(e) => setF({ ...f, price: e.target.value })} /></label>
        <label className="field">TVA<select value={f.vatRate} onChange={(e) => setF({ ...f, vatRate: Number(e.target.value) })}>{[19, 13, 7, 0].map((v) => <option key={v} value={v}>{v} %</option>)}</select></label>
      </div>
      <label className="field">Catégorie<select value={f.categoryId} onChange={(e) => setF({ ...f, categoryId: Number(e.target.value) })}>{categories.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></label>
      <label className="row"><input type="checkbox" checked={f.active} onChange={(e) => setF({ ...f, active: e.target.checked })} style={{ width: 22, height: 22 }} /> En vente</label>
      <button className="btn primary big" disabled={!f.name.trim() || !Number.isFinite(price)} onClick={() => onSave({ ...f, price, sort: Number(f.sort) || 0 })}>Enregistrer</button>
    </Modal>
  );
}

function CategoryForm({ c, onClose, onSave }: { c: any; onClose: () => void; onSave: (b: any) => void }) {
  const [f, setF] = useState({ name: c.name, color: c.color, station: c.station, sort: c.sort, active: !!c.active });
  return (
    <Modal title={c.id ? 'Modifier la catégorie' : 'Nouvelle catégorie'} onClose={onClose}>
      <label className="field">Nom<input value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></label>
      <div className="row">
        <label className="field grow">Bon de préparation<select value={f.station} onChange={(e) => setF({ ...f, station: e.target.value })}><option value="bar">Bar</option><option value="cuisine">Cuisine</option><option value="aucun">Aucun</option></select></label>
        <label className="field">Couleur<input type="color" value={f.color} onChange={(e) => setF({ ...f, color: e.target.value })} style={{ width: 80, padding: 4 }} /></label>
      </div>
      <label className="row"><input type="checkbox" checked={f.active} onChange={(e) => setF({ ...f, active: e.target.checked })} style={{ width: 22, height: 22 }} /> Visible</label>
      <button className="btn primary big" disabled={!f.name.trim()} onClick={() => onSave({ ...f, sort: Number(f.sort) || 0 })}>Enregistrer</button>
    </Modal>
  );
}

function TablesAdmin() {
  const toast = useToast();
  const { data, reload } = useAsync(() => get('/api/admin/tables'), []);
  const [name, setName] = useState('');
  const [zone, setZone] = useState('Salle');
  const save = async (f: () => Promise<any>) => { try { await f(); reload(); } catch (e: any) { toast(e.message, true); } };
  return (
    <div className="card" style={{ maxWidth: 800 }}>
      <div className="row wrap" style={{ marginBottom: 12 }}>
        <input placeholder="Nom (ex. 13)" value={name} onChange={(e) => setName(e.target.value)} style={inputStyle} />
        <input placeholder="Zone" value={zone} onChange={(e) => setZone(e.target.value)} style={inputStyle} />
        <button className="btn primary" disabled={!name.trim()} onClick={() => save(async () => { await post('/api/admin/tables', { name, zone, sort: (data?.length ?? 0) + 1 }); setName(''); })}>+ Table</button>
      </div>
      <table className="data"><thead><tr><th>Table</th><th>Zone</th><th></th></tr></thead>
        <tbody>{(data ?? []).map((t: any) => (
          <tr key={t.id} style={{ opacity: t.active ? 1 : .5 }}><td><b>{t.name}</b></td><td>{t.zone}</td>
            <td className="r"><button className="btn small" onClick={() => save(() => put(`/api/admin/tables/${t.id}`, { name: t.name, zone: t.zone, sort: t.sort, active: !t.active }))}>{t.active ? 'Désactiver' : 'Réactiver'}</button></td></tr>
        ))}</tbody></table>
    </div>
  );
}

function UsersAdmin() {
  const toast = useToast();
  const users = useAsync(() => get('/api/admin/users'), []);
  const roles = useAsync(() => get('/api/admin/roles'), []);
  const [edit, setEdit] = useState<any>(null);
  return (
    <div className="card" style={{ maxWidth: 800 }}>
      <div className="row" style={{ marginBottom: 10 }}><h3 className="grow">Utilisateurs</h3><button className="btn primary small" onClick={() => setEdit({ name: '', role_id: roles.data?.roles.find((r: any) => r.code === 'serveur')?.id, active: 1 })}>+ Utilisateur</button></div>
      <table className="data"><thead><tr><th>Nom</th><th>Rôle</th><th>État</th></tr></thead>
        <tbody>{(users.data ?? []).map((u: any) => <tr key={u.id} className="click" onClick={() => setEdit(u)} style={{ opacity: u.active ? 1 : .5 }}><td><b>{u.name}</b></td><td>{u.role}</td><td>{u.active ? 'Actif' : 'Désactivé'}</td></tr>)}</tbody></table>
      {edit && roles.data && <UserForm u={edit} roles={roles.data.roles} onClose={() => setEdit(null)} onSave={async (b) => {
        try { await (edit.id ? put(`/api/admin/users/${edit.id}`, b) : post('/api/admin/users', b)); setEdit(null); users.reload(); toast('Enregistré'); } catch (e: any) { toast(e.message, true); }
      }} />}
    </div>
  );
}

function UserForm({ u, roles, onClose, onSave }: { u: any; roles: any[]; onClose: () => void; onSave: (b: any) => void }) {
  const [f, setF] = useState({ name: u.name, roleId: u.role_id, active: !!u.active, pin: '' });
  const pinOk = /^\d{4,8}$/.test(f.pin);
  return (
    <Modal title={u.id ? `Modifier ${u.name}` : 'Nouvel utilisateur'} onClose={onClose}>
      <label className="field">Nom<input value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></label>
      <div className="field">Rôle<div className="chips">{roles.map((r) => <button key={r.id} className={`chip ${f.roleId === r.id ? 'on' : ''}`} onClick={() => setF({ ...f, roleId: r.id })}>{r.name}</button>)}</div></div>
      <label className="field">{u.id ? 'Nouveau code (laisser vide pour garder l’actuel)' : 'Code (4 à 8 chiffres)'}<input type="password" inputMode="numeric" value={f.pin} onChange={(e) => setF({ ...f, pin: e.target.value.replace(/\D/g, '').slice(0, 8) })} /></label>
      {u.id && <label className="row"><input type="checkbox" checked={f.active} onChange={(e) => setF({ ...f, active: e.target.checked })} style={{ width: 22, height: 22 }} /> Compte actif</label>}
      <button className="btn primary big" disabled={!f.name.trim() || (!u.id && !pinOk) || (!!f.pin && !pinOk)}
        onClick={() => onSave(u.id ? { name: f.name, roleId: f.roleId, active: f.active, ...(f.pin ? { pin: f.pin } : {}) } : { name: f.name, roleId: f.roleId, pin: f.pin })}>Enregistrer</button>
    </Modal>
  );
}

function RolesAdmin() {
  const toast = useToast();
  const { data, reload } = useAsync(() => get('/api/admin/roles'), []);
  if (!data) return null;
  const toggle = async (r: any, p: string) => {
    const permissions = r.permissions.includes(p) ? r.permissions.filter((x: string) => x !== p) : [...r.permissions, p];
    try { await put(`/api/admin/roles/${r.id}`, { permissions }); reload(); } catch (e: any) { toast(e.message, true); }
  };
  return (
    <div className="card">
      <p className="muted" style={{ marginTop: 0 }}>Cochez ce que chaque rôle peut faire. Les personnes concernées sont déconnectées pour que les nouveaux droits s’appliquent tout de suite.</p>
      <table className="data">
        <thead><tr><th>Droit</th>{data.roles.map((r: any) => <th key={r.id} className="r">{r.name}</th>)}</tr></thead>
        <tbody>{Object.entries(data.permissions).map(([p, label]) => (
          <tr key={p}><td>{label as string}</td>{data.roles.map((r: any) => (
            <td key={r.id} className="r"><input type="checkbox" style={{ width: 24, height: 24 }} checked={r.permissions.includes(p)} disabled={r.code === 'admin'} onChange={() => toggle(r, p)} /></td>
          ))}</tr>
        ))}</tbody>
      </table>
    </div>
  );
}

function SettingsAdmin({ s }: { s: Session }) {
  const toast = useToast();
  const { data } = useAsync(() => get('/api/settings'), []);
  const [f, setF] = useState<Record<string, string>>({});
  const [printers, setPrinters] = useState<string[]>([]);
  useEffect(() => { if (data) setF(data); }, [data]);
  useEffect(() => { window.caisseDesktop?.printers().then(setPrinters); }, []);
  const field = (k: string, label: string, ph = '') => <label className="field">{label}<input value={f[k] ?? ''} placeholder={ph} onChange={(e) => setF({ ...f, [k]: e.target.value })} /></label>;
  const printer = (k: string, label: string) => (
    <label className="field">{label}
      {printers.length ? <select value={f[k] ?? ''} onChange={(e) => setF({ ...f, [k]: e.target.value })}><option value="">{k === 'imprimante.ticket' ? 'Imprimante par défaut' : 'Même que les tickets'}</option>{printers.map((p) => <option key={p}>{p}</option>)}</select>
        : <input value={f[k] ?? ''} onChange={(e) => setF({ ...f, [k]: e.target.value })} placeholder="Nom de l’imprimante Windows" />}
    </label>
  );
  const keys = ['cafe.nom', 'cafe.adresse', 'cafe.tel', 'cafe.mf', 'ticket.pied', 'ticket.timbre', 'imprimante.ticket', 'imprimante.bar', 'imprimante.cuisine', 'verrouillage.apres_paiement'];
  return (
    <div className="card col" style={{ maxWidth: 700 }}>
      <h3>Établissement (en-tête des tickets)</h3>
      {field('cafe.nom', 'Nom')}
      {field('cafe.adresse', 'Adresse')}
      <div className="row">{field('cafe.tel', 'Téléphone')}{field('cafe.mf', 'Matricule fiscal')}</div>
      {field('ticket.pied', 'Message en bas du ticket', 'Merci de votre visite !')}
      <label className="field">Timbre fiscal sur chaque ticket (millimes, 0 = aucun)<input inputMode="numeric" value={f['ticket.timbre'] ?? '0'} onChange={(e) => setF({ ...f, 'ticket.timbre': e.target.value.replace(/\D/g, '') })} /></label>
      <h3>Imprimantes</h3>
      {printer('imprimante.ticket', 'Tickets clients et rapports')}
      {printer('imprimante.bar', 'Bons bar')}
      {printer('imprimante.cuisine', 'Bons cuisine')}
      <SyncPanel />
      <h3>Sécurité</h3>
      <label className="row"><input type="checkbox" checked={f['verrouillage.apres_paiement'] === '1'} onChange={(e) => setF({ ...f, 'verrouillage.apres_paiement': e.target.checked ? '1' : '0' })} style={{ width: 22, height: 22 }} /> Verrouiller la caisse après chaque encaissement</label>
      <button className="btn primary big" onClick={async () => {
        try { await put('/api/settings', Object.fromEntries(keys.filter((k) => f[k] !== undefined).map((k) => [k, f[k]]))); await s.refresh(); toast('Paramètres enregistrés'); } catch (e: any) { toast(e.message, true); }
      }}>Enregistrer</button>
    </div>
  );
}

function SyncPanel() {
  const toast = useToast();
  const { data, reload, setData } = useAsync(() => get('/api/sync'), []);
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => { const t = setInterval(reload, 20000); return () => clearInterval(t); }, [reload]);
  if (!data) return null;
  const pending = data.pending.orders + data.pending.shifts + data.pending.settlements;
  const act = async (f: () => Promise<any>) => { setBusy(true); try { setData(await f()); } catch (e: any) { toast(e.message, true); } finally { setBusy(false); } };
  return (
    <>
      <h3>Statistiques en ligne</h3>
      {data.linked ? (
        <div className="col" style={{ gap: 8 }}>
          <div className="row wrap">
            <span className={`pill ${data.lastError ? 'warn' : 'ok'}`}>{data.lastError ? 'En attente' : 'Synchronisé'}</span>
            <span className="muted">{data.lastSuccess ? `Dernier envoi : ${new Date(data.lastSuccess).toLocaleString('fr-FR')}` : 'Aucun envoi pour l’instant'}</span>
            <span className="muted">· {pending} élément(s) en attente</span>
          </div>
          {data.lastError && <div className="error">{data.lastError}</div>}
          <div className="row">
            <button className="btn small" disabled={busy} onClick={() => act(() => post('/api/sync/now'))}>Envoyer maintenant</button>
            <button className="btn small danger" disabled={busy} onClick={() => act(() => api('DELETE', '/api/sync'))}>Délier</button>
          </div>
        </div>
      ) : (
        <div className="col" style={{ gap: 8 }}>
          <p className="muted" style={{ margin: 0 }}>Collez le code de liaison affiché sur la page des statistiques en ligne (Paramètres → Ajouter une caisse). Les ventes seront envoyées dès qu’internet est disponible ; la caisse continue de fonctionner sans.</p>
          <label className="field">Code de liaison<input value={code} placeholder="CAISSE1.…" onChange={(e) => setCode(e.target.value.trim())} /></label>
          <button className="btn small primary" disabled={busy || !code.startsWith('CAISSE1.')} onClick={() => act(async () => { const r = await put('/api/sync', { code }); setCode(''); toast('Caisse liée'); return r; })}>Lier cette caisse</button>
        </div>
      )}
    </>
  );
}

const ACTIONS: Record<string, string> = {
  'synchro.liee': 'Statistiques en ligne liées', 'synchro.deliee': 'Statistiques en ligne déliées',
  'connexion': 'Connexion', 'connexion.echec': 'Code incorrect', 'article.annule': 'Article annulé', 'remise': 'Remise', 'commande.annulee': 'Commande annulée',
  'caisse.ouverture': 'Ouverture caisse', 'caisse.cloture': 'Clôture Z', 'menu.prix': 'Prix modifié', 'menu.article': 'Article modifié', 'menu.categorie': 'Catégorie modifiée',
  'utilisateur.cree': 'Utilisateur créé', 'utilisateur.modifie': 'Utilisateur modifié', 'role.modifie': 'Droits modifiés', 'parametres': 'Paramètres', 'installation': 'Installation',
  'table.transfert': 'Transfert de table', 'table.fusion': 'Fusion de tables', 'client.cree': 'Client créé', 'ardoise.reglement': 'Règlement ardoise', 'autorisation.refusee': 'Autorisation refusée',
};

function AuditLog() {
  const { data } = useAsync(() => get('/api/audit'), []);
  if (!data) return null;
  return (
    <div className="card">
      <p style={{ marginTop: 0 }} className={data.intact ? '' : 'error'}>{data.intact ? '✓ Journal intact : aucune ligne n’a été modifiée ou supprimée.' : '⚠ Le journal a été modifié en dehors du logiciel !'}</p>
      <table className="data">
        <thead><tr><th>Date</th><th>Qui</th><th>Action</th><th>Détails</th></tr></thead>
        <tbody>{data.entries.map((e: any) => (
          <tr key={e.id}><td className="num" style={{ whiteSpace: 'nowrap' }}>{new Date(e.at).toLocaleString('fr-FR')}</td>
            <td>{e.user_name ?? '—'}{e.approver_name && <><br /><small className="muted">autorisé par {e.approver_name}</small></>}</td>
            <td><b>{ACTIONS[e.action] ?? e.action}</b></td>
            <td className="muted" style={{ fontSize: '.85rem' }}>{Object.entries(e.details).map(([k, v]) => `${k}: ${typeof v === 'object' ? JSON.stringify(v) : v}`).join(' · ')}</td></tr>
        ))}</tbody>
      </table>
    </div>
  );
}
