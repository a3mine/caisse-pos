import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from 'react';
import { fmt, get } from './api';

export function Modal({ title, onClose, children, wide }: { title: string; onClose?: () => void; children: ReactNode; wide?: boolean }) {
  return (
    <div className="overlay" onPointerDown={(e) => e.target === e.currentTarget && onClose?.()}>
      <div className={`modal ${wide ? 'wide' : ''}`} role="dialog" aria-label={title}>
        <div className="row"><h2 className="grow">{title}</h2>{onClose && <button className="btn ghost small" onClick={onClose}>✕</button>}</div>
        {children}
      </div>
    </div>
  );
}

export function PinPad({ length = 4, max = 8, onSubmit, error, busy }: { length?: number; max?: number; onSubmit: (pin: string) => void; error?: string; busy?: boolean }) {
  const [pin, setPin] = useState('');
  useEffect(() => { if (error) setPin(''); }, [error]);
  const press = (k: string) => {
    if (busy) return;
    if (k === '⌫') return setPin((p) => p.slice(0, -1));
    if (k === 'OK') { if (pin.length >= 4) onSubmit(pin); return; }
    setPin((p) => (p.length < max ? p + k : p));
  };
  useEffect(() => {
    const h = (e: KeyboardEvent) => {
      if (/^\d$/.test(e.key)) press(e.key);
      else if (e.key === 'Backspace') press('⌫');
      else if (e.key === 'Enter') press('OK');
    };
    window.addEventListener('keydown', h);
    return () => window.removeEventListener('keydown', h);
  });
  return (
    <div className="col" style={{ alignItems: 'center' }}>
      <div className="dots">{Array.from({ length: Math.max(length, pin.length) }, (_, i) => <span key={i} className={i < pin.length ? 'on' : ''} />)}</div>
      <div className="error">{error}</div>
      <div className="keypad">
        {['1', '2', '3', '4', '5', '6', '7', '8', '9', '⌫', '0', 'OK'].map((k) => (
          <button key={k} onClick={() => press(k)} style={k === 'OK' ? { background: 'var(--accent)', color: '#fff', fontSize: '1.2rem' } : undefined}>{k}</button>
        ))}
      </div>
    </div>
  );
}

/** Numeric keypad for amounts in DT (with millimes). */
export function AmountPad({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  const press = (k: string) => {
    if (k === '⌫') return onChange(value.slice(0, -1));
    if (k === ',') return onChange(value.includes(',') ? value : (value || '0') + ',');
    const dec = value.split(',')[1];
    if (dec !== undefined && dec.length >= 3) return;
    onChange(value === '0' ? k : value + k);
  };
  return (
    <div className="keypad light" style={{ gridTemplateColumns: 'repeat(3, 1fr)' }}>
      {['7', '8', '9', '4', '5', '6', '1', '2', '3', ',', '0', '⌫'].map((k) => <button key={k} onClick={() => press(k)}>{k}</button>)}
    </div>
  );
}

// ---------- toasts ----------
const ToastCtx = createContext<(msg: string, err?: boolean) => void>(() => {});
export const useToast = () => useContext(ToastCtx);
export function ToastHost({ children }: { children: ReactNode }) {
  const [t, setT] = useState<{ msg: string; err?: boolean; id: number } | null>(null);
  const show = useCallback((msg: string, err?: boolean) => {
    const id = Date.now();
    setT({ msg, err, id });
    setTimeout(() => setT((cur) => (cur?.id === id ? null : cur)), err ? 4000 : 2200);
  }, []);
  return <ToastCtx.Provider value={show}>{children}{t && <div className={`toast ${t.err ? 'err' : ''}`}>{t.msg}</div>}</ToastCtx.Provider>;
}

/** Manager approval ("code gérant"): pick who approves, then their PIN. */
export function ApprovalDialog({ perm, onDone }: { perm: string; onDone: (a: { approverId: number; pin: string } | null) => void }) {
  const [users, setUsers] = useState<{ id: number; name: string; role: string }[]>([]);
  const [who, setWho] = useState<number | null>(null);
  useEffect(() => { get('/api/users/public').then((u) => setUsers(u.filter((x: any) => x.role !== 'Serveur'))); }, []);
  const labels: Record<string, string> = {
    'commandes.annuler_ligne': 'annuler un article envoyé', 'commandes.remise': 'accorder une remise',
  };
  return (
    <Modal title="Code gérant requis" onClose={() => onDone(null)}>
      <p className="muted" style={{ margin: 0 }}>Un responsable doit autoriser : <b>{labels[perm] ?? perm}</b>.</p>
      <div className="chips">{users.map((u) => <button key={u.id} className={`chip ${who === u.id ? 'on' : ''}`} onClick={() => setWho(u.id)}>{u.name}</button>)}</div>
      {who && <div className="light" style={{ display: 'flex', justifyContent: 'center' }}><PinPad onSubmit={(pin) => onDone({ approverId: who, pin })} /></div>}
    </Modal>
  );
}

export const Money = ({ v }: { v: number }) => <span className="num">{fmt(v)}</span>;

export function useAsync<T>(fn: () => Promise<T>, deps: unknown[]) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState('');
  const reload = useCallback(() => { fn().then(setData, (e) => setError(e.message)); }, deps); // eslint-disable-line
  useEffect(reload, [reload]);
  return { data, error, reload, setData };
}
