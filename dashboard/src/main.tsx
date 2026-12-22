import { createClient, type Session } from '@supabase/supabase-js';
import { Fragment, useEffect, useMemo, useState } from 'react';
import { createRoot } from 'react-dom/client';
import './style.css';
import { Logo, BRAND, COPYRIGHT } from '../../shared/brand';

const url = import.meta.env.VITE_SUPABASE_URL as string;
const anon = import.meta.env.VITE_SUPABASE_ANON_KEY as string;
const sb = createClient(url, anon);

const fmt = (m: number) => {
  const v = Math.abs(Math.round(m));
  return `${m < 0 ? '-' : ''}${Math.floor(v / 1000).toLocaleString('fr-FR')},${String(v % 1000).padStart(3, '0')}`;
};
const dt = (m: number) => `${fmt(m)} DT`;
const day = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const ago = (iso: string) => {
  const s = (Date.now() - Date.parse(iso)) / 1000;
  if (s < 90) return 'à l’instant';
  if (s < 3600) return `il y a ${Math.round(s / 60)} min`;
  if (s < 86400) return `il y a ${Math.round(s / 3600)} h`;
  return `le ${new Date(iso).toLocaleDateString('fr-FR')}`;
};
const methodLabel: Record<string, string> = { especes: 'Espèces', carte: 'Carte', ardoise: 'Ardoise' };

function App() {
  const [session, setSession] = useState<Session | null>(null);
  const [ready, setReady] = useState(false);
  useEffect(() => {
    sb.auth.getSession().then(({ data }) => { setSession(data.session); setReady(true); });
    const { data } = sb.auth.onAuthStateChange((_e, s) => setSession(s));
    return () => data.subscription.unsubscribe();
  }, []);
  if (!url || !anon) return <div className="center"><p>Configuration manquante (VITE_SUPABASE_URL / VITE_SUPABASE_ANON_KEY).</p></div>;
  if (!ready) return null;
  return session ? <Home email={session.user.email ?? ''} /> : <Login />;
}

function Login() {
  const [mode, setMode] = useState<'in' | 'up'>('in');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [msg, setMsg] = useState('');
  const [busy, setBusy] = useState(false);
  const go = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true); setMsg('');
    const r = mode === 'in' ? await sb.auth.signInWithPassword({ email, password }) : await sb.auth.signUp({ email, password });
    setBusy(false);
    if (r.error) setMsg(r.error.message === 'Invalid login credentials' ? 'E-mail ou mot de passe incorrect' : r.error.message);
    else if (mode === 'up' && !r.data.session) setMsg('Compte créé. Confirmez votre e-mail puis connectez-vous.');
  };
  return (
    <div className="center">
      <form className="card login" onSubmit={go}>
        <div className="brandline"><Logo size={36} /><b>{BRAND}</b></div>
        <h1>Statistiques de votre café</h1>
        <p className="muted">{mode === 'in' ? 'Connectez-vous pour suivre vos ventes en direct.' : 'Créez votre compte propriétaire.'}</p>
        <label>E-mail<input type="email" autoComplete="email" required value={email} onChange={(e) => setEmail(e.target.value)} /></label>
        <label>Mot de passe<input type="password" autoComplete={mode === 'in' ? 'current-password' : 'new-password'} minLength={8} required value={password} onChange={(e) => setPassword(e.target.value)} /></label>
        {msg && <p className="msg">{msg}</p>}
        <button className="btn primary" disabled={busy}>{mode === 'in' ? 'Se connecter' : 'Créer le compte'}</button>
        <button type="button" className="link" onClick={() => setMode(mode === 'in' ? 'up' : 'in')}>{mode === 'in' ? 'Pas encore de compte ? Créer un compte' : 'Déjà un compte ? Se connecter'}</button>
      </form>
      <p className="copyright">{COPYRIGHT}</p>
    </div>
  );
}

function Home({ email }: { email: string }) {
  const [cafes, setCafes] = useState<any[] | null>(null);
  const [cafe, setCafe] = useState<string>(localStorage.getItem('cafe') ?? '');
  const [tab, setTab] = useState<'ventes' | 'z' | 'caisses'>('ventes');
  const load = async () => {
    const { data } = await sb.from('cafes').select('id, name').order('name');
    setCafes(data ?? []);
    if (data?.length && !data.some((c) => c.id === cafe)) setCafe(data[0].id);
  };
  useEffect(() => { load(); }, []); // eslint-disable-line
  useEffect(() => { if (cafe) localStorage.setItem('cafe', cafe); }, [cafe]);
  if (!cafes) return null;
  if (!cafes.length) return <NewCafe onCreated={load} />;
  return (
    <div className="app">
      <header>
        <Logo size={34} bare />
        <select value={cafe} onChange={(e) => setCafe(e.target.value)} aria-label="Café">{cafes.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select>
        <nav>
          {(['ventes', 'z', 'caisses'] as const).map((t) => <button key={t} className={tab === t ? 'on' : ''} onClick={() => setTab(t)}>{t === 'ventes' ? 'Ventes' : t === 'z' ? 'Clôtures Z' : 'Caisses'}</button>)}
        </nav>
        <button className="link light" onClick={() => sb.auth.signOut()} title={email}>Déconnexion</button>
      </header>
      <main>
        {tab === 'ventes' && <Sales cafe={cafe} />}
        {tab === 'z' && <ZList cafe={cafe} />}
        {tab === 'caisses' && <Devices cafe={cafe} />}
        <p className="copyright">{COPYRIGHT}</p>
      </main>
    </div>
  );
}

function NewCafe({ onCreated }: { onCreated: () => void }) {
  const [name, setName] = useState('');
  const [err, setErr] = useState('');
  return (
    <div className="center">
      <div className="card login">
        <h1>Votre café</h1>
        <p className="muted">Donnez un nom à votre établissement. Vous pourrez ensuite y lier votre caisse.</p>
        <label>Nom<input value={name} onChange={(e) => setName(e.target.value)} /></label>
        {err && <p className="msg">{err}</p>}
        <button className="btn primary" disabled={!name.trim()} onClick={async () => { const r = await sb.rpc('create_cafe', { p_name: name }); if (r.error) setErr(r.error.message); else onCreated(); }}>Créer</button>
        <button className="link" onClick={() => sb.auth.signOut()}>Déconnexion</button>
      </div>
    </div>
  );
}

function Live({ cafe }: { cafe: string }) {
  const [rows, setRows] = useState<any[]>([]);
  useEffect(() => {
    let stop = false;
    const load = async () => { const { data } = await sb.from('live_status').select('updated_at, data').eq('cafe_id', cafe); if (!stop) setRows(data ?? []); };
    load();
    const t = setInterval(load, 30000);
    return () => { stop = true; clearInterval(t); };
  }, [cafe]);
  if (!rows.length) return <div className="card live"><b>Aucune caisse liée pour l’instant.</b> <span className="muted">Ouvrez l’onglet Caisses pour en ajouter une.</span></div>;
  return (
    <>{rows.map((r, i) => {
      const d = r.data;
      const stale = Date.now() - Date.parse(r.updated_at) > 5 * 60_000;
      return (
        <div key={i} className="card live">
          <div className="live-head"><span className={`dot ${stale ? 'off' : 'on'}`} />{stale ? `Caisse hors ligne · dernier contact ${ago(r.updated_at)}` : `En direct · ${ago(r.updated_at)}`}</div>
          {d.shift ? (
            <div className="kpis">
              <div><small>Caisse ouverte par</small><b>{d.shift.opened_by}</b><small>{new Date(d.shift.opened_at).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' })}</small></div>
              <div><small>Encaissé depuis l’ouverture</small><b>{dt(d.shift.net)}</b><small>{d.shift.orders} tickets</small></div>
              <div><small>Tables en cours</small><b>{d.open_orders}</b><small>{dt(d.open_total)}</small></div>
              <div><small>Espèces attendues</small><b>{dt(d.shift.expected_cash)}</b></div>
              <div><small>Annulations</small><b>{d.shift.cancelled_lines}</b><small>{dt(d.shift.cancelled_value)}</small></div>
            </div>
          ) : <p className="muted" style={{ margin: 0 }}>Caisse fermée.</p>}
        </div>
      );
    })}</>
  );
}

function Bars({ data, label, value, title }: { data: any[]; label: (d: any) => string; value: (d: any) => number; title: (d: any) => string }) {
  const max = Math.max(1, ...data.map(value));
  const [hover, setHover] = useState<number | null>(null);
  if (!data.length) return <p className="muted">Aucune vente sur la période.</p>;
  return (
    <div className="vbars" role="img" aria-label="Graphique">
      {data.map((d, i) => (
        <div key={i} className="vbar" onPointerEnter={() => setHover(i)} onPointerLeave={() => setHover(null)}>
          {hover === i && <div className="tip">{title(d)}</div>}
          <div className="col"><div className="fill" style={{ height: `${(value(d) / max) * 100}%` }} /></div>
          <small>{label(d)}</small>
        </div>
      ))}
    </div>
  );
}

function HBars({ rows }: { rows: { label: string; value: number; extra?: string }[] }) {
  const max = Math.max(1, ...rows.map((r) => r.value));
  return (
    <table className="hbars"><tbody>{rows.map((r) => (
      <tr key={r.label}><td>{r.label}</td><td className="barcell"><div className="fill" style={{ width: `${(r.value / max) * 100}%` }} /></td><td className="r">{dt(r.value)}{r.extra && <small className="muted"> · {r.extra}</small>}</td></tr>
    ))}</tbody></table>
  );
}

function Sales({ cafe }: { cafe: string }) {
  const today = new Date();
  const presets: [string, () => [Date, Date]][] = [
    ['Aujourd’hui', () => [today, today]],
    ['Hier', () => { const y = new Date(); y.setDate(y.getDate() - 1); return [y, y]; }],
    ['7 jours', () => { const f = new Date(); f.setDate(f.getDate() - 6); return [f, today]; }],
    ['30 jours', () => { const f = new Date(); f.setDate(f.getDate() - 29); return [f, today]; }],
    ['Ce mois', () => [new Date(today.getFullYear(), today.getMonth(), 1), today]],
  ];
  const [p, setP] = useState(0);
  const [from, to] = useMemo(() => presets[p][1]().map(day), [p]); // eslint-disable-line
  const [s, setS] = useState<any>(null);
  const [err, setErr] = useState('');
  useEffect(() => {
    setS(null);
    sb.rpc('cafe_stats', { p_cafe: cafe, p_from: from, p_to: to }).then((r) => (r.error ? setErr(r.error.message) : setS(r.data)));
  }, [cafe, from, to]);
  const multiDay = from !== to;
  return (
    <div className="stack">
      <Live cafe={cafe} />
      <div className="filters">{presets.map(([l], i) => <button key={l} className={`chip ${p === i ? 'on' : ''}`} onClick={() => setP(i)}>{l}</button>)}</div>
      {err && <p className="msg">{err}</p>}
      {s && (<>
        <div className="card kpis">
          <div><small>Chiffre d’affaires</small><b className="hero">{dt(s.net)}</b></div>
          <div><small>Tickets</small><b>{s.orders}</b></div>
          <div><small>Ticket moyen</small><b>{dt(s.orders ? s.net / s.orders : 0)}</b></div>
          <div><small>Remises</small><b>{dt(s.discounts)}</b></div>
        </div>
        <div className="grid2">
          <div className="card">
            <h2>{multiDay ? 'Par jour' : 'Par heure'}</h2>
            {multiDay
              ? <Bars data={s.by_day} label={(d) => new Date(d.day).toLocaleDateString('fr-FR', { day: 'numeric', month: 'numeric' })} value={(d) => d.total} title={(d) => `${new Date(d.day).toLocaleDateString('fr-FR', { weekday: 'long', day: 'numeric', month: 'long' })} : ${dt(d.total)} · ${d.orders} tickets`} />
              : <Bars data={s.by_hour} label={(d) => `${d.hour}h`} value={(d) => d.total} title={(d) => `${d.hour}h–${d.hour + 1}h : ${dt(d.total)} · ${d.orders} tickets`} />}
          </div>
          <div className="card">
            <h2>Paiements</h2>
            <HBars rows={s.by_method.map((m: any) => ({ label: methodLabel[m.method] ?? m.method, value: m.total }))} />
            <h2 style={{ marginTop: 18 }}>Serveurs</h2>
            <HBars rows={s.by_waiter.map((w: any) => ({ label: w.waiter, value: w.total, extra: `${w.orders} tickets` }))} />
          </div>
        </div>
        <div className="grid2">
          <div className="card">
            <h2>Articles les plus vendus</h2>
            <table className="data"><thead><tr><th>Article</th><th className="r">Qté</th><th className="r">Total</th></tr></thead>
              <tbody>{s.by_product.slice(0, 25).map((r: any) => <tr key={r.product}><td>{r.product}{r.category && <small className="muted"> · {r.category}</small>}</td><td className="r">{r.qty}</td><td className="r">{dt(r.total)}</td></tr>)}</tbody></table>
          </div>
          <div className="card">
            <h2>Annulations après envoi</h2>
            {s.cancellations.length ? (
              <table className="data"><thead><tr><th>Article</th><th className="r">Fois</th><th className="r">Valeur</th></tr></thead>
                <tbody>{s.cancellations.map((c: any) => <tr key={c.product}><td>{c.product}</td><td className="r">{c.times}</td><td className="r">{dt(c.total)}</td></tr>)}</tbody></table>
            ) : <p className="muted">Aucune annulation.</p>}
          </div>
        </div>
      </>)}
    </div>
  );
}

function ZList({ cafe }: { cafe: string }) {
  const [rows, setRows] = useState<any[] | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  useEffect(() => {
    sb.from('z_reports').select('uuid, z_number, opened_at, closed_at, opened_by, closed_by, opening_cash, counted_cash, expected_cash, totals')
      .eq('cafe_id', cafe).order('closed_at', { ascending: false }).limit(120).then(({ data }) => setRows(data ?? []));
  }, [cafe]);
  if (!rows) return null;
  if (!rows.length) return <div className="card"><p className="muted">Aucune clôture Z reçue pour l’instant.</p></div>;
  return (
    <div className="card">
      <table className="data">
        <thead><tr><th>Z</th><th>Clôture</th><th className="r">CA</th><th className="r">Écart caisse</th></tr></thead>
        <tbody>{rows.map((z) => {
          const gap = (z.counted_cash ?? 0) - (z.expected_cash ?? 0);
          return (<Fragment key={z.uuid}>
            <tr className="click" onClick={() => setOpen(open === z.uuid ? null : z.uuid)}>
              <td><b>N° {z.z_number}</b></td><td>{new Date(z.closed_at).toLocaleString('fr-FR', { dateStyle: 'short', timeStyle: 'short' })}<br /><small className="muted">{z.closed_by}</small></td>
              <td className="r">{dt(z.totals.net)}</td><td className={`r ${gap < 0 ? 'neg' : ''}`}>{gap === 0 ? '✓ 0' : dt(gap)}</td>
            </tr>
            {open === z.uuid && <tr><td colSpan={4}>
              <div className="zdetail">
                <span>Tickets <b>{z.totals.orders}</b></span><span>Espèces <b>{dt(z.totals.byMethod.especes)}</b></span><span>Carte <b>{dt(z.totals.byMethod.carte)}</b></span>
                <span>Ardoise <b>{dt(z.totals.byMethod.ardoise)}</b></span><span>Remises <b>{dt(z.totals.discounts)}</b></span><span>Annulations <b>{z.totals.cancelledLines} ({dt(z.totals.cancelledValue)})</b></span>
                <span>Fond <b>{dt(z.opening_cash)}</b></span><span>Attendu <b>{dt(z.expected_cash)}</b></span><span>Compté <b>{dt(z.counted_cash)}</b></span>
              </div>
            </td></tr>}
          </Fragment>);
        })}</tbody>
      </table>
    </div>
  );
}

function Devices({ cafe }: { cafe: string }) {
  const [rows, setRows] = useState<any[]>([]);
  const [code, setCode] = useState('');
  const [name, setName] = useState('Caisse');
  const [err, setErr] = useState('');
  const load = () => sb.from('devices').select('id, name, revoked, created_at, last_seen').eq('cafe_id', cafe).order('created_at').then(({ data }) => setRows(data ?? []));
  useEffect(() => { load(); setCode(''); }, [cafe]); // eslint-disable-line
  const add = async () => {
    setErr('');
    const r = await sb.rpc('create_device', { p_cafe: cafe, p_name: name });
    if (r.error) return setErr(r.error.message);
    // The link code bundles this site's public Supabase address and key with the device token.
    const json = JSON.stringify({ u: url.replace(/\/$/, ''), k: anon, t: r.data });
    setCode('CAISSE1.' + btoa(json).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''));
    load();
  };
  return (
    <div className="stack">
      <div className="card">
        <h2>Ajouter une caisse</h2>
        {code ? (<>
          <p>Sur la caisse : <b>Gestion → Paramètres → Statistiques en ligne</b>, collez ce code puis touchez « Lier cette caisse ». <b>Il ne sera plus affiché</b> : ne le partagez avec personne.</p>
          <textarea readOnly value={code} rows={4} onFocus={(e) => e.target.select()} />
          <div className="row"><button className="btn primary" onClick={() => navigator.clipboard.writeText(code)}>Copier le code</button><button className="btn" onClick={() => setCode('')}>Terminé</button></div>
        </>) : (
          <div className="row"><input value={name} onChange={(e) => setName(e.target.value)} aria-label="Nom de la caisse" /><button className="btn primary" onClick={add}>Générer un code de liaison</button></div>
        )}
        {err && <p className="msg">{err}</p>}
      </div>
      <div className="card">
        <h2>Caisses liées</h2>
        <table className="data"><thead><tr><th>Nom</th><th>Dernier contact</th><th></th></tr></thead>
          <tbody>{rows.map((d) => (
            <tr key={d.id} style={{ opacity: d.revoked ? .5 : 1 }}><td><b>{d.name}</b></td><td>{d.revoked ? 'Révoquée' : d.last_seen ? ago(d.last_seen) : 'Jamais'}</td>
              <td className="r">{!d.revoked && <button className="btn small danger" onClick={async () => { if (confirm(`Révoquer « ${d.name} » ? Elle ne pourra plus envoyer de ventes.`)) { await sb.rpc('revoke_device', { p_device: d.id }); load(); } }}>Révoquer</button>}</td></tr>
          ))}</tbody></table>
      </div>
    </div>
  );
}

createRoot(document.getElementById('root')!).render(<App />);
