import { createHash, randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import type { DB } from './db.js';

/** Every permission the app knows. The server checks these on every request. */
export const PERMISSIONS = {
  'commandes.prendre': 'Prendre des commandes',
  'commandes.toutes': 'Voir les commandes des autres serveurs',
  'commandes.annuler_ligne': 'Annuler un article déjà envoyé',
  'commandes.remise': 'Accorder une remise',
  'commandes.transferer': 'Transférer une table',
  'paiements.encaisser': 'Encaisser',
  'caisse.session': 'Ouvrir et fermer la caisse (Z)',
  'clients.gerer': 'Gérer les clients (ardoise)',
  'rapports.voir': 'Voir les rapports',
  'menu.gerer': 'Gérer le menu et les prix',
  'tables.gerer': 'Gérer les tables',
  'utilisateurs.gerer': 'Gérer les utilisateurs et les rôles',
  'parametres.gerer': 'Modifier les paramètres',
  'journal.voir': 'Voir le journal d’activité',
} as const;
export type Permission = keyof typeof PERMISSIONS;
export const ALL_PERMISSIONS = Object.keys(PERMISSIONS) as Permission[];

export const DEFAULT_ROLES: { code: string; name: string; permissions: Permission[] }[] = [
  { code: 'admin', name: 'Administrateur', permissions: ALL_PERMISSIONS },
  {
    code: 'gerant',
    name: 'Gérant',
    permissions: ALL_PERMISSIONS.filter((p) => p !== 'utilisateurs.gerer' && p !== 'parametres.gerer'),
  },
  {
    code: 'caissier',
    name: 'Caissier',
    permissions: ['commandes.prendre', 'commandes.toutes', 'commandes.transferer', 'paiements.encaisser', 'caisse.session'],
  },
  { code: 'serveur', name: 'Serveur', permissions: ['commandes.prendre'] },
];

// ---------- PIN hashing (scrypt, per-user salt) ----------

export function hashPin(pin: string): string {
  const salt = randomBytes(16);
  const hash = scryptSync(pin, salt, 32, { N: 16384, r: 8, p: 1 });
  return `scrypt$${salt.toString('hex')}$${hash.toString('hex')}`;
}

export function verifyPin(pin: string, stored: string): boolean {
  const [scheme, saltHex, hashHex] = stored.split('$');
  if (scheme !== 'scrypt' || !saltHex || !hashHex) return false;
  const expected = Buffer.from(hashHex, 'hex');
  const actual = scryptSync(pin, Buffer.from(saltHex, 'hex'), expected.length, { N: 16384, r: 8, p: 1 });
  return timingSafeEqual(actual, expected);
}

export const PIN_RE = /^\d{4,8}$/;
const MAX_ATTEMPTS = 5;
const LOCK_MINUTES = 2;

export interface AuthUser {
  id: number;
  name: string;
  role: string;
  roleName: string;
  permissions: Set<Permission>;
}

export class AuthError extends Error {
  constructor(message: string, public status = 401) {
    super(message);
  }
}

function sha256(s: string) {
  return createHash('sha256').update(s).digest('hex');
}

function now() {
  return new Date().toISOString();
}

/** Loads a user with their role's permissions, or null if missing/disabled. */
export function loadUser(db: DB, userId: number): AuthUser | null {
  const row = db
    .prepare(
      `SELECT u.id, u.name, r.code, r.name AS role_name, r.permissions
       FROM users u JOIN roles r ON r.id = u.role_id WHERE u.id = ? AND u.active = 1`,
    )
    .get(userId) as { id: number; name: string; code: string; role_name: string; permissions: string } | undefined;
  if (!row) return null;
  return {
    id: row.id,
    name: row.name,
    role: row.code,
    roleName: row.role_name,
    permissions: new Set(JSON.parse(row.permissions) as Permission[]),
  };
}

/**
 * Checks a user's PIN with lockout after repeated failures.
 * Used both for login and for manager approval of sensitive actions.
 */
export function checkPin(db: DB, userId: number, pin: string): AuthUser {
  const row = db
    .prepare('SELECT id, pin_hash, failed_attempts, locked_until, active FROM users WHERE id = ?')
    .get(userId) as { id: number; pin_hash: string; failed_attempts: number; locked_until: string | null; active: number } | undefined;
  if (!row || !row.active) throw new AuthError('Utilisateur inconnu');
  if (row.locked_until && row.locked_until > now()) {
    throw new AuthError('Trop d’essais. Réessayez dans quelques minutes.', 429);
  }
  if (!PIN_RE.test(pin) || !verifyPin(pin, row.pin_hash)) {
    const attempts = row.failed_attempts + 1;
    const lock = attempts >= MAX_ATTEMPTS ? new Date(Date.now() + LOCK_MINUTES * 60_000).toISOString() : null;
    db.prepare('UPDATE users SET failed_attempts = ?, locked_until = ? WHERE id = ?').run(lock ? 0 : attempts, lock, userId);
    audit(db, { userId, action: 'connexion.echec', details: { verrouille: !!lock } });
    throw new AuthError(lock ? 'Trop d’essais. Compte bloqué 2 minutes.' : 'Code incorrect', lock ? 429 : 401);
  }
  db.prepare('UPDATE users SET failed_attempts = 0, locked_until = NULL WHERE id = ?').run(userId);
  return loadUser(db, userId)!;
}

/**
 * "Code gérant": a manager approves an action the current user can't do alone.
 * Goes through checkPin, so the same lockout protects manager PINs from guessing.
 */
export function approveWithPin(db: DB, approverId: number, pin: string, perm: Permission): AuthUser {
  let u: AuthUser;
  try {
    u = checkPin(db, approverId, pin);
  } catch (e) {
    if (e instanceof AuthError) throw new AuthError(e.message, e.status === 429 ? 429 : 403);
    throw e;
  }
  if (!u.permissions.has(perm)) {
    audit(db, { userId: approverId, action: 'autorisation.refusee', details: { permission: perm } });
    throw new AuthError(`${u.name} n’a pas cette autorisation`, 403);
  }
  return u;
}

// ---------- Sessions ----------

const IDLE_MINUTES = 30;
const MAX_HOURS = 14;

export function createSession(db: DB, userId: number): string {
  const token = randomBytes(32).toString('base64url');
  const t = now();
  db.prepare('INSERT INTO sessions (token_hash, user_id, created_at, last_seen) VALUES (?, ?, ?, ?)').run(sha256(token), userId, t, t);
  return token;
}

export function resolveSession(db: DB, token: string | undefined): AuthUser {
  if (!token) throw new AuthError('Non connecté');
  const h = sha256(token);
  const s = db.prepare('SELECT user_id, created_at, last_seen FROM sessions WHERE token_hash = ?').get(h) as
    | { user_id: number; created_at: string; last_seen: string }
    | undefined;
  if (!s) throw new AuthError('Session expirée');
  const idle = Date.now() - Date.parse(s.last_seen) > IDLE_MINUTES * 60_000;
  const tooOld = Date.now() - Date.parse(s.created_at) > MAX_HOURS * 3600_000;
  const user = loadUser(db, s.user_id);
  if (idle || tooOld || !user) {
    db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(h);
    throw new AuthError('Session expirée');
  }
  db.prepare('UPDATE sessions SET last_seen = ? WHERE token_hash = ?').run(now(), h);
  return user;
}

export function endSession(db: DB, token: string) {
  db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(sha256(token));
}

export function endUserSessions(db: DB, userId: number) {
  db.prepare('DELETE FROM sessions WHERE user_id = ?').run(userId);
}

// ---------- Audit log (hash chain) ----------

export function audit(
  db: DB,
  e: { userId?: number | null; authorizedBy?: number | null; action: string; details?: unknown },
) {
  const prev = db.prepare('SELECT hash FROM audit_log ORDER BY id DESC LIMIT 1').get() as { hash: string } | undefined;
  const prevHash = prev?.hash ?? 'GENESIS';
  const at = now();
  const details = JSON.stringify(e.details ?? {});
  const hash = sha256([prevHash, at, e.userId ?? '', e.authorizedBy ?? '', e.action, details].join('|'));
  db.prepare(
    'INSERT INTO audit_log (at, user_id, authorized_by, action, details, prev_hash, hash) VALUES (?, ?, ?, ?, ?, ?, ?)',
  ).run(at, e.userId ?? null, e.authorizedBy ?? null, e.action, details, prevHash, hash);
}

/** Recomputes the chain. Returns the id of the first broken entry, or null if intact. */
export function verifyAuditChain(db: DB): number | null {
  const rows = db.prepare('SELECT * FROM audit_log ORDER BY id').all() as {
    id: number; at: string; user_id: number | null; authorized_by: number | null; action: string; details: string; prev_hash: string; hash: string;
  }[];
  let prev = 'GENESIS';
  for (const r of rows) {
    const h = sha256([prev, r.at, r.user_id ?? '', r.authorized_by ?? '', r.action, r.details].join('|'));
    if (r.prev_hash !== prev || r.hash !== h) return r.id;
    prev = r.hash;
  }
  return null;
}
