import { useEffect, useState } from 'react';
import { get, post, setToken } from '../api';
import { PinPad } from '../ui';
import { Logo, BRAND, COPYRIGHT } from '../../../shared/brand';

const initials = (n: string) => n.split(/\s+/).map((w) => w[0]).join('').slice(0, 2).toUpperCase();
const colors = ['#0f766e', '#334155', '#0e7490', '#9f1239', '#134e4a', '#1d4ed8', '#3f6212'];

export function Login({ onLogin }: { onLogin: () => void }) {
  const [users, setUsers] = useState<{ id: number; name: string; role: string }[]>([]);
  const [cafe, setCafe] = useState('');
  const [sel, setSel] = useState<number | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    get('/api/users/public').then(setUsers);
    get('/api/setup/status').then((s) => setCafe(s.cafe));
  }, []);
  const submit = async (pin: string) => {
    setBusy(true);
    setError('');
    try {
      const r = await post('/api/login', { userId: sel, pin });
      setToken(r.token);
      onLogin();
    } catch (e: any) { setError(e.message); } finally { setBusy(false); }
  };
  const user = users.find((u) => u.id === sel);
  return (
    <div className="login">
      <div className="people">
        <div className="brandline"><Logo size={36} /><b>{BRAND}</b></div>
        <div><h1>{cafe || 'Bienvenue'}</h1><p className="muted">Touchez votre nom pour commencer.</p></div>
        <div className="avatars">
          {users.map((u) => (
            <button key={u.id} className={`avatar ${sel === u.id ? 'on' : ''}`} onClick={() => { setSel(u.id); setError(''); }}>
              <span className="circle" style={{ background: colors[u.id % colors.length] }}>{initials(u.name)}</span>
              <b>{u.name}</b><small>{u.role}</small>
            </button>
          ))}
        </div>
        <p className="copyright">{COPYRIGHT}</p>
      </div>
      <div className="pad">
        {user ? (<><h2>Bonjour {user.name}</h2><p style={{ margin: 0, opacity: .9 }}>Entrez votre code</p><PinPad onSubmit={submit} error={error} busy={busy} /></>)
          : <><Logo size={190} bare /><p style={{ margin: '10px 0 0', fontSize: '1.15rem', fontWeight: 600 }}>Choisissez votre nom</p></>}
      </div>
    </div>
  );
}

export function Setup({ onDone }: { onDone: () => void }) {
  const [cafeName, setCafe] = useState('');
  const [adminName, setAdmin] = useState('');
  const [pin, setPin] = useState('');
  const [pin2, setPin2] = useState('');
  const [demo, setDemo] = useState(true);
  const [error, setError] = useState('');
  const go = async () => {
    if (pin !== pin2) return setError('Les deux codes ne correspondent pas');
    try { await post('/api/setup', { cafeName, adminName, pin, demo }); onDone(); } catch (e: any) { setError(e.message); }
  };
  return (
    <div className="empty">
      <div className="card col" style={{ width: 'min(480px, 100%)', textAlign: 'left' }}>
        <div className="brandline"><Logo size={36} /><b>{BRAND}</b></div>
        <h1>Installation de la caisse</h1>
        <p className="muted" style={{ margin: 0 }}>Créez le compte administrateur. Gardez ce code secret : il donne accès à tout.</p>
        <label className="field">Nom du café<input value={cafeName} onChange={(e) => setCafe(e.target.value)} /></label>
        <label className="field">Votre nom (administrateur)<input value={adminName} onChange={(e) => setAdmin(e.target.value)} /></label>
        <div className="row">
          <label className="field grow">Code (4 à 8 chiffres)<input type="password" inputMode="numeric" value={pin} onChange={(e) => setPin(e.target.value.replace(/\D/g, ''))} /></label>
          <label className="field grow">Confirmer<input type="password" inputMode="numeric" value={pin2} onChange={(e) => setPin2(e.target.value.replace(/\D/g, ''))} /></label>
        </div>
        <label className="row"><input type="checkbox" checked={demo} onChange={(e) => setDemo(e.target.checked)} style={{ width: 22, height: 22 }} /> Créer un menu et des tables d’exemple</label>
        <div className="error">{error}</div>
        <button className="btn primary big" disabled={!cafeName || !adminName || pin.length < 4} onClick={go}>Créer</button>
        <p className="copyright">{COPYRIGHT}</p>
      </div>
    </div>
  );
}
