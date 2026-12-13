import { app, BrowserWindow, dialog, ipcMain, Menu, safeStorage, shell } from 'electron';
import { randomBytes } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { startServer } from '../server/index';

const PORT = 4310;
let mainWindow: BrowserWindow | null = null;
let origin = '';

if (!app.requestSingleInstanceLock()) app.quit();
app.on('second-instance', () => { mainWindow?.show(); mainWindow?.focus(); });

/**
 * The database key never sits on disk in clear: it is encrypted with the
 * Windows user account (DPAPI via safeStorage), so a copied database file is unreadable.
 */
function databaseKey(dir: string): string {
  const file = join(dir, 'cle.bin');
  if (existsSync(file)) {
    const buf = readFileSync(file);
    return safeStorage.isEncryptionAvailable() && buf[0] !== 0x7b ? safeStorage.decryptString(buf) : JSON.parse(buf.toString()).key;
  }
  const key = randomBytes(32).toString('hex');
  writeFileSync(file, safeStorage.isEncryptionAvailable() ? safeStorage.encryptString(key) : JSON.stringify({ key }), { mode: 0o600 });
  return key;
}

/** Keeps the last 30 daily copies of the (encrypted) database. */
function backup(dbFile: string, dir: string) {
  if (!existsSync(dbFile)) return;
  const target = join(dir, 'sauvegardes');
  mkdirSync(target, { recursive: true });
  const name = `caisse-${new Date().toISOString().slice(0, 10)}.db`;
  if (!existsSync(join(target, name))) copyFileSync(dbFile, join(target, name));
  const files = readdirSync(target).filter((f) => f.endsWith('.db')).sort();
  for (const f of files.slice(0, Math.max(0, files.length - 30))) rmSync(join(target, f));
}

async function createWindow() {
  const dir = app.getPath('userData');
  mkdirSync(dir, { recursive: true });
  const dbFile = join(dir, 'caisse.db');
  backup(dbFile, dir);
  let server;
  try {
    server = await startServer({ dbFile, dbKey: databaseKey(dir), port: PORT, webDir: join(__dirname, '..', 'web') });
  } catch (e: any) {
    dialog.showErrorBox('Caisse', `Impossible de démarrer : ${e.message}`);
    return app.quit();
  }
  origin = server.address;
  server.db.pragma('wal_checkpoint(TRUNCATE)');

  mainWindow = new BrowserWindow({
    width: 1366, height: 768, minWidth: 1024, minHeight: 700, show: false, backgroundColor: '#f4efe6',
    fullscreen: !process.argv.includes('--fenetre'),
    autoHideMenuBar: true,
    webPreferences: { preload: join(__dirname, 'preload.cjs'), contextIsolation: true, nodeIntegration: false, sandbox: true },
  });
  Menu.setApplicationMenu(null);
  mainWindow.webContents.on('will-navigate', (e, url) => { if (!url.startsWith(origin)) e.preventDefault(); });
  mainWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  mainWindow.once('ready-to-show', () => mainWindow!.show());
  await mainWindow.loadURL(origin);
}

// Silent printing on the Windows printer chosen in Paramètres (80 mm ticket printer).
ipcMain.handle('print', async (e, html: string, printer?: string) => {
  if (!e.senderFrame?.url.startsWith(origin) || typeof html !== 'string') throw new Error('refusé');
  const w = new BrowserWindow({ show: false, webPreferences: { sandbox: true, javascript: false } });
  try {
    await w.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(html));
    await new Promise<void>((resolve, reject) =>
      w.webContents.print({ silent: true, printBackground: false, deviceName: printer || undefined, margins: { marginType: 'none' } },
        (ok, reason) => (ok ? resolve() : reject(new Error(`Impression impossible : ${reason}`)))));
  } finally { w.destroy(); }
});
ipcMain.handle('printers', async (e) => {
  if (!e.senderFrame?.url.startsWith(origin)) return [];
  return (await mainWindow!.webContents.getPrintersAsync()).map((p) => p.name);
});

app.whenReady().then(createWindow);
app.on('window-all-closed', () => app.quit());
app.on('web-contents-created', (_e, wc) => wc.on('will-attach-webview', (ev) => ev.preventDefault()));
void shell;
