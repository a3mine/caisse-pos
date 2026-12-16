import Database from 'better-sqlite3-multiple-ciphers';

export type DB = Database.Database;

/**
 * Opens the local database. When a key is given the whole file is encrypted
 * (SQLCipher-compatible), so copying the file off the caisse PC reveals nothing.
 */
export function openDatabase(file: string, key?: string): DB {
  const db = new Database(file);
  if (key) {
    db.pragma(`cipher='sqlcipher'`);
    db.pragma(`key='${key.replace(/'/g, "''")}'`);
  }
  // Fails here with "file is not a database" if the key is wrong.
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  db.pragma('synchronous = FULL');
  migrate(db);
  return db;
}

const MIGRATIONS: string[] = [
  `
  CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);

  CREATE TABLE roles (
    id INTEGER PRIMARY KEY,
    code TEXT UNIQUE NOT NULL,
    name TEXT NOT NULL,
    permissions TEXT NOT NULL,          -- JSON array of permission codes
    builtin INTEGER NOT NULL DEFAULT 0
  );

  CREATE TABLE users (
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL,
    role_id INTEGER NOT NULL REFERENCES roles(id),
    pin_hash TEXT NOT NULL,
    active INTEGER NOT NULL DEFAULT 1,
    failed_attempts INTEGER NOT NULL DEFAULT 0,
    locked_until TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE sessions (
    token_hash TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id),
    created_at TEXT NOT NULL,
    last_seen TEXT NOT NULL
  );

  CREATE TABLE categories (
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL,
    color TEXT NOT NULL DEFAULT '#8a6d3b',
    station TEXT NOT NULL DEFAULT 'bar' CHECK (station IN ('bar','cuisine','aucun')),
    sort INTEGER NOT NULL DEFAULT 0,
    active INTEGER NOT NULL DEFAULT 1
  );

  CREATE TABLE products (
    id INTEGER PRIMARY KEY,
    category_id INTEGER NOT NULL REFERENCES categories(id),
    name TEXT NOT NULL,
    price INTEGER NOT NULL CHECK (price >= 0),   -- millimes
    vat_rate INTEGER NOT NULL DEFAULT 19,        -- percent
    sort INTEGER NOT NULL DEFAULT 0,
    active INTEGER NOT NULL DEFAULT 1
  );

  CREATE TABLE dining_tables (
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL,
    zone TEXT NOT NULL DEFAULT 'Salle',
    sort INTEGER NOT NULL DEFAULT 0,
    active INTEGER NOT NULL DEFAULT 1
  );

  CREATE TABLE shifts (
    id INTEGER PRIMARY KEY,
    uuid TEXT UNIQUE NOT NULL,
    opened_by INTEGER NOT NULL REFERENCES users(id),
    opened_at TEXT NOT NULL,
    opening_cash INTEGER NOT NULL,
    closed_by INTEGER REFERENCES users(id),
    closed_at TEXT,
    counted_cash INTEGER,
    expected_cash INTEGER,
    z_number INTEGER UNIQUE,
    z_totals TEXT                               -- JSON snapshot, frozen at close
  );

  CREATE TABLE orders (
    id INTEGER PRIMARY KEY,
    uuid TEXT UNIQUE NOT NULL,
    number INTEGER NOT NULL,
    shift_id INTEGER NOT NULL REFERENCES shifts(id),
    table_id INTEGER REFERENCES dining_tables(id),
    kind TEXT NOT NULL CHECK (kind IN ('sur_place','emporter')),
    status TEXT NOT NULL DEFAULT 'ouverte' CHECK (status IN ('ouverte','payee','annulee')),
    waiter_id INTEGER NOT NULL REFERENCES users(id),
    discount INTEGER NOT NULL DEFAULT 0,        -- millimes
    discount_reason TEXT,
    created_at TEXT NOT NULL,
    closed_at TEXT
  );
  CREATE INDEX orders_status ON orders(status);
  CREATE INDEX orders_shift ON orders(shift_id);

  CREATE TABLE order_lines (
    id INTEGER PRIMARY KEY,
    order_id INTEGER NOT NULL REFERENCES orders(id),
    product_id INTEGER NOT NULL REFERENCES products(id),
    name TEXT NOT NULL,
    station TEXT NOT NULL,
    unit_price INTEGER NOT NULL,
    vat_rate INTEGER NOT NULL,
    qty INTEGER NOT NULL CHECK (qty > 0),
    note TEXT,
    sent_at TEXT,
    cancelled_at TEXT,
    cancelled_by INTEGER REFERENCES users(id),
    cancel_reason TEXT,
    created_by INTEGER NOT NULL REFERENCES users(id),
    created_at TEXT NOT NULL
  );
  CREATE INDEX lines_order ON order_lines(order_id);

  CREATE TABLE payments (
    id INTEGER PRIMARY KEY,
    uuid TEXT UNIQUE NOT NULL,
    order_id INTEGER NOT NULL REFERENCES orders(id),
    shift_id INTEGER NOT NULL REFERENCES shifts(id),
    method TEXT NOT NULL CHECK (method IN ('especes','carte','ardoise')),
    amount INTEGER NOT NULL CHECK (amount > 0),
    customer_id INTEGER REFERENCES customers(id),
    user_id INTEGER NOT NULL REFERENCES users(id),
    created_at TEXT NOT NULL
  );

  CREATE TABLE customers (
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL,
    phone TEXT,
    active INTEGER NOT NULL DEFAULT 1
  );

  CREATE TABLE customer_settlements (
    id INTEGER PRIMARY KEY,
    customer_id INTEGER NOT NULL REFERENCES customers(id),
    shift_id INTEGER NOT NULL REFERENCES shifts(id),
    method TEXT NOT NULL CHECK (method IN ('especes','carte')),
    amount INTEGER NOT NULL CHECK (amount > 0),
    user_id INTEGER NOT NULL REFERENCES users(id),
    created_at TEXT NOT NULL
  );

  -- Append-only, hash-chained: any edit or deletion breaks the chain.
  CREATE TABLE audit_log (
    id INTEGER PRIMARY KEY,
    at TEXT NOT NULL,
    user_id INTEGER,
    authorized_by INTEGER,
    action TEXT NOT NULL,
    details TEXT NOT NULL,
    prev_hash TEXT NOT NULL,
    hash TEXT NOT NULL
  );
  CREATE TRIGGER audit_no_update BEFORE UPDATE ON audit_log
    BEGIN SELECT RAISE(ABORT, 'journal en lecture seule'); END;
  CREATE TRIGGER audit_no_delete BEFORE DELETE ON audit_log
    BEGIN SELECT RAISE(ABORT, 'journal en lecture seule'); END;

  -- Closed shifts (Z) are frozen.
  CREATE TRIGGER z_frozen BEFORE UPDATE ON shifts
    WHEN OLD.closed_at IS NOT NULL
    BEGIN SELECT RAISE(ABORT, 'Z déjà clôturé'); END;
  CREATE TRIGGER payments_no_delete BEFORE DELETE ON payments
    BEGIN SELECT RAISE(ABORT, 'paiement non supprimable'); END;
  `,
  `
  -- What has already been sent online (kept apart so frozen Z rows are never updated).
  CREATE TABLE sync_log (kind TEXT NOT NULL, ref TEXT NOT NULL, synced_at TEXT NOT NULL, PRIMARY KEY (kind, ref));
  `,
];

function migrate(db: DB) {
  const version = db.pragma('user_version', { simple: true }) as number;
  for (let v = version; v < MIGRATIONS.length; v++) {
    db.transaction(() => {
      db.exec(MIGRATIONS[v]);
      db.pragma(`user_version = ${v + 1}`);
    })();
  }
}
