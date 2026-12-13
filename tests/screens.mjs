// Walks through the main screens in Chrome and saves screenshots. Usage: node tests/screens.mjs http://127.0.0.1:4310 /tmp/shots
import { chromium } from 'playwright-core';
const [url, out] = process.argv.slice(2);
const browser = await chromium.launch({ executablePath: process.env.CHROME ?? '/usr/bin/google-chrome', args: ['--no-sandbox'] });
const page = await browser.newPage({ viewport: { width: 1366, height: 768 } });
const errors = [];
page.on('pageerror', (e) => errors.push(e.message));
page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
// Browser print dialog would block: stub it.
await page.addInitScript(() => { window.print = () => {}; HTMLIFrameElement.prototype.__p = 1; });
const shot = (n) => page.screenshot({ path: `${out}/${n}.png` });
const click = (t, o = {}) => page.getByRole('button', { name: t, exact: o.exact ?? false }).first().click();
const pin = async (p) => { for (const d of p) await page.locator('.keypad button', { hasText: new RegExp(`^${d}$`) }).first().click(); await page.locator('.keypad button', { hasText: 'OK' }).click(); };

await page.goto(url);
await page.getByLabel('Nom du café').fill('Café Prestige');
await page.getByLabel('Votre nom (administrateur)').fill('Ahmed');
await page.getByLabel('Code (4 à 8 chiffres)').fill('1234');
await page.getByLabel('Confirmer').fill('1234');
await shot('01-installation');
await click('Créer');
await page.waitForSelector('.avatar');
await page.locator('.avatar').first().click();
await shot('02-connexion');
await pin('1234');
await page.waitForSelector('.topbar');
// add staff
await click('Gestion'); await click('Utilisateurs');
for (const [n, r, p] of [['Sami', 'Serveur', '3333'], ['Leila', 'Caissier', '2222']]) {
  await click('+ Utilisateur');
  await page.getByLabel('Nom').fill(n);
  await page.locator('.modal .chip', { hasText: r }).click();
  await page.getByLabel('Code (4 à 8 chiffres)').fill(p);
  await click('Enregistrer');
  await page.waitForTimeout(300);
}
await shot('03-utilisateurs');
await click('Rôles et droits'); await page.waitForTimeout(300); await shot('04-roles');
// open caisse
await click('Caisse', { exact: true }); await click('Ouvrir la caisse');
for (const k of ['5', '0']) await page.locator('.modal .keypad button', { hasText: new RegExp(`^${k}$`) }).click();
await page.locator('.modal').getByRole('button', { name: 'Ouvrir la caisse' }).click();
await page.waitForTimeout(400);
// order on table 3
await click('Salle', { exact: true });
await page.waitForSelector('.table');
await page.locator('.table', { hasText: /^3/ }).click();
await page.waitForSelector('.product');
await click('Express'); await click('Express'); await click('Capucin');
await page.locator('.cat', { hasText: 'Snack' }).click(); await click('Chapati');
await page.locator('.line', { hasText: 'Chapati' }).click(); await click('Note');
await page.locator('.modal .chip', { hasText: 'Sans piment' }).click(); await page.locator('.modal').getByRole('button', { name: 'Valider' }).click();
await page.waitForTimeout(300);
await shot('05-commande');
await click('Envoyer'); await page.waitForTimeout(400);
await click('Encaisser'); await page.waitForTimeout(300);
await page.locator('.modal .chip', { hasText: '20 DT' }).click();
await shot('06-encaissement');
await page.locator('.modal').getByRole('button', { name: /^Valider/ }).click();
await page.waitForTimeout(400);
await shot('07-rendu');
await click('Terminé');
// a second table left open
await page.locator('.table', { hasText: /^7/ }).click();
await page.locator('.cat', { hasText: 'Thés' }).click(); await click('Thé aux pignons'); await click('Thé aux pignons');
await page.locator('.cat', { hasText: 'Boissons' }).click(); await click('Citronnade');
await click('Envoyer'); await page.waitForTimeout(300);
await click('← Salle'); await page.waitForTimeout(400);
await shot('08-salle');
// cancel needs manager code
await page.locator('.table', { hasText: /^7/ }).click();
await page.locator('.line', { hasText: 'Citronnade' }).click();
await click('Annuler l’article');
await page.locator('.modal .chip', { hasText: 'Erreur de saisie' }).click();
await page.locator('.modal').getByRole('button', { name: 'Valider' }).click();
await page.waitForTimeout(300);
await click('← Salle');
// login as serveur: limited tabs
await click('Verrouiller');
await page.locator('.avatar', { hasText: 'Sami' }).click(); await pin('3333');
await page.waitForSelector('.topbar'); await page.waitForTimeout(400);
await shot('09-serveur');
await page.locator('.table', { hasText: /^5/ }).click();
await page.locator('.cat', { hasText: 'Viennoiseries' }).click(); await click('Croissant'); await page.locator('.cat', { hasText: 'Cafés' }).click(); await click('Express');
await click('Envoyer');
await page.waitForTimeout(300);
await page.locator('.line', { hasText: 'Express' }).click();
await click('Annuler l’article');
await page.locator('.modal .chip', { hasText: 'Client a changé' }).click();
await page.locator('.modal').getByRole('button', { name: 'Valider' }).click();
await page.waitForSelector('text=Code gérant requis');
await page.locator('.modal .chip', { hasText: 'Ahmed' }).click();
await shot('10-code-gerant');
await pin('1234');
await page.waitForTimeout(400);
await shot('11-apres-annulation');
await click('Verrouiller');
await page.locator('.avatar', { hasText: 'Ahmed' }).click(); await pin('1234');
await page.waitForSelector('.topbar');
await click('Rapports'); await page.waitForTimeout(500); await shot('12-rapports');
await click('Caisse', { exact: true }); await page.waitForTimeout(500); await shot('13-caisse');
await click('Gestion'); await click('Menu et prix'); await page.waitForTimeout(300); await shot('14-menu');
await click('Journal'); await page.waitForTimeout(300); await shot('15-journal');
console.log(errors.length ? 'ERREURS:\n' + errors.join('\n') : 'aucune erreur console');
await browser.close();
