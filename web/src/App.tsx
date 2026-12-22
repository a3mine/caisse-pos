import { useCallback, useEffect, useRef, useState } from 'react';
import { get, onSessionExpired, post, setApprovalHandler, setPrinterSettings, setToken, type User } from './api';
import { Admin } from './screens/Admin';
import { Caisse } from './screens/Caisse';
import { Customers } from './screens/Customers';
import { Floor } from './screens/Floor';
import { Login, Setup } from './screens/Login';
import { OrderScreen } from './screens/OrderScreen';
import { Reports } from './screens/Reports';
import { ApprovalDialog, ToastHost } from './ui';
import { Logo, BRAND } from '../../shared/brand';

export interface Session { user: User; shift: any | null; cafe: string; can: (p: string) => boolean; refresh: () => Promise<void>; logout: () => void }

const IDLE_LOCK_MS = 3 * 60_000;

export function App() {
  const [state, setState] = useState<'loading' | 'setup' | 'login' | 'in'>('loading');
  const [me, setMe] = useState<{ user: User; shift: any; cafe: string } | null>(null);
  const [tab, setTab] = useState('salle');
  const [orderId, setOrderId] = useState<number | null>(null);
  const [approval, setApproval] = useState<{ perm: string; resolve: (a: any) => void } | null>(null);

  const refresh = useCallback(async () => {
    const m = await get('/api/me');
    setMe(m);
    setPrinterSettings(await get('/api/settings'));
  }, []);

  const logout = useCallback(() => {
    post('/api/logout').catch(() => {});
    setToken(null);
    setMe(null);
    setOrderId(null);
    setState('login');
  }, []);

  useEffect(() => {
    onSessionExpired(() => { setMe(null); setOrderId(null); setState('login'); });
    setApprovalHandler((perm) => new Promise((resolve) => setApproval({ perm, resolve })));
    (async () => {
      const s = await get('/api/setup/status');
      if (s.needsSetup) return setState('setup');
      try { await refresh(); setState('in'); } catch { setState('login'); }
    })();
  }, [refresh]);

  // Lock the till after a few minutes without a touch.
  const timer = useRef<number>(undefined);
  useEffect(() => {
    if (state !== 'in') return;
    const reset = () => { clearTimeout(timer.current); timer.current = window.setTimeout(logout, IDLE_LOCK_MS); };
    reset();
    window.addEventListener('pointerdown', reset);
    window.addEventListener('keydown', reset);
    return () => { clearTimeout(timer.current); window.removeEventListener('pointerdown', reset); window.removeEventListener('keydown', reset); };
  }, [state, logout]);

  const content = () => {
    if (state === 'loading') return <div className="empty">Chargement…</div>;
    if (state === 'setup') return <Setup onDone={() => setState('login')} />;
    if (state === 'login' || !me) return <Login onLogin={async () => { await refresh(); setTab(''); setState('in'); }} />;
    const can = (p: string) => me.user.permissions.includes(p);
    const s: Session = { ...me, can, refresh, logout };
    const tabs = [
      can('commandes.prendre') && ['salle', 'Salle'],
      can('caisse.session') && ['caisse', 'Caisse'],
      (can('clients.gerer') || can('paiements.encaisser')) && ['clients', 'Clients'],
      can('rapports.voir') && ['rapports', 'Rapports'],
      (can('menu.gerer') || can('tables.gerer') || can('utilisateurs.gerer') || can('parametres.gerer') || can('journal.voir')) && ['gestion', 'Gestion'],
    ].filter(Boolean) as [string, string][];
    const current = tabs.find(([k]) => k === tab)?.[0] ?? tabs[0]?.[0];
    return (
      <div className="shell">
        <header className="topbar">
          <span className="brand"><Logo size={30} title={BRAND} />{me.cafe || BRAND}</span>
          {tabs.map(([k, label]) => (
            <button key={k} className={`tab ${current === k && !orderId ? 'on' : ''}`} onClick={() => { setOrderId(null); setTab(k); }}>{label}</button>
          ))}
          <div className="who">
            <span className={`pill ${me.shift ? 'ok' : 'off'}`}>{me.shift ? 'Caisse ouverte' : 'Caisse fermée'}</span>
            <span><b>{me.user.name}</b> <span style={{ opacity: .7 }}>· {me.user.roleName}</span></span>
            <button className="btn small dark" style={{ background: 'rgba(255,255,255,.12)', borderColor: 'transparent' }} onClick={logout}>Verrouiller</button>
          </div>
        </header>
        <main className="main">
          {orderId != null ? (
            <OrderScreen s={s} orderId={orderId} onClose={() => setOrderId(null)} />
          ) : current === 'salle' ? (
            <Floor s={s} onOpen={setOrderId} />
          ) : current === 'caisse' ? (
            <Caisse s={s} />
          ) : current === 'clients' ? (
            <Customers s={s} />
          ) : current === 'rapports' ? (
            <Reports />
          ) : current === 'gestion' ? (
            <Admin s={s} />
          ) : (
            <div className="empty">Aucun accès n’est attribué à votre compte.</div>
          )}
        </main>
      </div>
    );
  };

  return (
    <ToastHost>
      {content()}
      {approval && <ApprovalDialog perm={approval.perm} onDone={(a) => { approval.resolve(a); setApproval(null); }} />}
    </ToastHost>
  );
}
