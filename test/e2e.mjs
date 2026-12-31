// Drives the real extension, the tool and the translator file. Run: npm test
import { createRequire } from 'node:module';
import { mkdtempSync, cpSync, readFileSync, writeFileSync, mkdirSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { serve } from './site.mjs';
const { chromium } = createRequire(import.meta.url)('playwright');

const root = path.resolve(import.meta.dirname, '..');
const tmp = mkdtempSync(path.join(tmpdir(), 'ic-'));
const shots = process.env.SHOTS; if (shots) mkdirSync(shots, { recursive: true });
let last = Date.now();
const step = (m) => { console.log('✓', m, `(${Date.now() - last} ms)`); last = Date.now(); };
const server = await serve(8124);

// Without a real toolbar click there is no activeTab grant, so the test copy names the demo host instead.
const ext = path.join(tmp, 'ext');
cpSync(path.join(root, 'dist/in-context-extension'), ext, { recursive: true });
const mf = JSON.parse(readFileSync(path.join(ext, 'manifest.json')));
writeFileSync(path.join(ext, 'manifest.json'), JSON.stringify({ ...mf, host_permissions: ['http://localhost/*'] }));

const ctx = await chromium.launchPersistentContext(path.join(tmp, 'profile'), {
  channel: 'chromium', viewport: { width: 1440, height: 900 }, acceptDownloads: true,
  args: [`--disable-extensions-except=${ext}`, `--load-extension=${ext}`],
});
ctx.setDefaultTimeout(6000);
const errors = [];
ctx.on('page', (p) => p.on('pageerror', (e) => errors.push(e.stack)));

try {
  // Find the unpacked extension's id.
  const find = await ctx.newPage();
  await find.goto('chrome://extensions');
  const id = await find.evaluate(() => new Promise((ok) => chrome.developerPrivate.getExtensionsInfo({}, (l) => ok(l.find((e) => /In Context/.test(e.name)).id))));
  await find.close();
  const base = `chrome-extension://${id}/`;

  const site = await ctx.newPage();
  const popup = await ctx.newPage();
  const capture = async (lang, expectName) => {
    await site.goto(`http://localhost:8124/${lang}/basket`);
    await popup.goto(base + 'popup.html');
    const tab = await popup.evaluate(async () => (await chrome.tabs.query({ url: 'http://localhost/*' }))[0].id);
    await popup.goto(`${base}popup.html?tab=${tab}`);
    await popup.waitForFunction(() => document.getElementById('lang').value);
    assert.equal(await popup.inputValue('#lang'), lang);
    assert.equal(await popup.inputValue('#name'), expectName);
    if (expectName !== 'Basket') await popup.fill('#name', 'Basket');
    await popup.click('#go');
    await popup.waitForFunction(() => /Saved “/.test(document.getElementById('status').textContent), null, { timeout: 15000 });
    assert.equal(await site.evaluate(() => document.documentElement.outerHTML.includes('data-ic-')), false, 'page left clean');
  };
  await capture('en', 'Basket – Spoke & Co');
  await capture('fr', 'Basket');
  await capture('de', 'Basket');
  step('extension captures three languages under one name, and leaves the page clean');
  if (shots) { await popup.setViewportSize({ width: 300, height: 330 }); await popup.screenshot({ path: shots + '/popup.png' }); }
  await popup.close();

  const studio = await ctx.newPage();
  await studio.setViewportSize({ width: 1440, height: 900 });
  await studio.goto(base + 'studio.html');
  const frameOf = (p) => p.frameLocator('iframe[style*="visible"]');
  const tab = (p, name) => p.locator('.bar .tab', { hasText: name }).click();
  await studio.locator('.bar .tab', { hasText: 'French' }).waitFor();
  await tab(studio, 'French');
  await frameOf(studio).locator('h1', { hasText: 'Votre panier' }).waitFor();
  step('captures appear in the tool');

  const f = frameOf(studio);
  assert.equal(await f.locator('h1').evaluate((e) => getComputedStyle(e).color), 'rgb(200, 85, 61)');
  assert.equal(await f.locator('x-rating p').evaluate((e) => getComputedStyle(e).color), 'rgb(1, 2, 3)');
  assert.equal(await f.locator('#typed').inputValue(), 'typed by user');
  assert.equal(await f.locator('#s').inputValue(), 'Next-day delivery');
  assert.deepEqual(await f.locator('html').evaluate((e) => [...e.ownerDocument.fonts].map((x) => x.family + x.status)), ['Xloaded']);
  assert.ok(await f.locator('header img').evaluate((e) => e.naturalWidth > 0));
  assert.ok(await f.locator('#ic use').evaluate((e) => e.getBBox().width > 0));
  assert.equal(await f.locator('html').evaluate((e) => e.ownerDocument.scripts.length), 0);
  step('snapshot keeps injected CSS, web fonts, shadow DOM, form values, images and icons, with no scripts');

  // Click text the way a person would, by screen position.
  const clickOn = async (p, loc) => {
    await loc.evaluate((e) => e.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' }));
    const b = await loc.boundingBox();
    await p.mouse.click(b.x + Math.min(30, b.width / 2), b.y + Math.min(14, b.height / 2));
  };
  const marked = (p) => p.locator('.labels .item').count();
  await clickOn(studio, f.locator('#lead'));
  assert.equal(await marked(studio), 1);
  await clickOn(studio, f.locator('#lead')); assert.equal(await marked(studio), 0);
  await clickOn(studio, f.locator('#lead'));
  await clickOn(studio, f.locator('.card p'));          // sits under a full-card link
  await clickOn(studio, f.locator('#msg'));             // placeholder
  await clickOn(studio, f.locator('#s'));               // selected option
  await clickOn(studio, f.locator('#dis'));             // disabled button
  await clickOn(studio, f.locator('x-rating p'));       // shadow DOM
  await clickOn(studio, f.locator('.row div', { hasText: 'Helmet' })); // carousel
  await clickOn(studio, f.locator('.scroll p').last()); // scrolling panel
  assert.equal(await marked(studio), 8);
  await studio.locator('.check', { hasText: 'In all languages' }).locator('input').check();
  await clickOn(studio, f.locator('footer a'));
  assert.equal(await marked(studio), 9);
  await tab(studio, 'German');
  await frameOf(studio).locator('h1', { hasText: 'Ihr Warenkorb' }).waitFor();
  assert.equal(await marked(studio), 2, 'the footer link, plus the placeholder nobody marked');
  const foot = frameOf(studio).locator('footer p');
  await studio.locator('.check', { hasText: 'In all languages' }).locator('input').uncheck();
  await clickOn(studio, foot); assert.equal(await marked(studio), 1, 'a placeholder can be cleared');
  await tab(studio, 'French'); await tab(studio, 'German'); assert.equal(await marked(studio), 1);
  await clickOn(studio, foot); assert.equal(await marked(studio), 2);
  step('text containing STRING_PLACEHOLDER is marked automatically, and can be cleared');

  // Settings: change the list on the extension's own page while the project is open.
  const opts = await ctx.newPage();
  await opts.goto(base + 'popup.html');
  const opening = ctx.waitForEvent('page');
  await opts.click('#settings');
  const settings = await opening;
  await settings.waitForURL(base + 'settings.html');
  const list = settings.locator('textarea');
  assert.equal(await list.inputValue(), 'STRING_PLACEHOLDER');
  const count = (n) => studio.waitForFunction((want) => document.querySelectorAll('.labels .item').length === want, n);
  await list.fill(''); await settings.click('text=Save'); await count(2); // the placeholder was re-marked by hand above
  await list.fill('Summe\n\n  Rahmen 54 \nSumme'); await settings.click('text=Save'); await count(4);
  if (shots) await settings.screenshot({ path: shots + '/settings.png' });
  await settings.reload();
  assert.equal(await list.inputValue(), 'Summe\nRahmen 54', 'tidied and remembered');
  await settings.close(); await opts.close();
  await studio.bringToFront();
  await studio.click('.side >> text=Settings');
  await studio.fill('dialog textarea', 'STRING_PLACEHOLDER\nSumme'); await studio.click('dialog >> text=Save'); await count(3);
  step('the strings can be changed in settings, and borders update straight away');
  await studio.locator('.check', { hasText: 'In all languages' }).locator('input').check();
  await tab(studio, 'French');
  step('marking works on links, placeholders, menus, disabled buttons, shadow DOM, carousels, and across languages');

  await f.locator('html').evaluate((e) => { const w = e.ownerDocument.defaultView; w.scrollTo(0, 0); e.querySelector('.row').scrollLeft = 0; e.querySelector('.scroll').scrollTop = 0; });
  await studio.waitForTimeout(300);
  assert.ok(await studio.locator('.box.todo').count() >= 3);
  assert.ok(await studio.locator('.arrow.down').isVisible());
  await studio.setViewportSize({ width: 1440, height: 899 });
  if (shots) await studio.screenshot({ path: shots + '/studio.png' });

  await studio.reload();
  await studio.locator('.labels .item').first().waitFor();
  assert.equal(await marked(studio), 9);
  step('the project survives a reload');

  // No native file dialog in tests, so take the download route.
  const noPicker = (p) => p.evaluate(() => { delete window.showSaveFilePicker; window.showSaveFilePicker = undefined; });
  await noPicker(studio);
  const file = path.join(tmp, 'spoke.html');
  let dl = studio.waitForEvent('download');
  await studio.click('text=Create translator file');
  await studio.fill('dialog input', 'Spoke website'); await studio.click('dialog >> text=Continue');
  await (await dl).saveAs(file);
  assert.ok(!readFileSync(file, 'utf8').includes('hunter2'), 'no passwords in the file');
  if (shots) cpSync(file, shots + '/sample.html');
  step(`translator file created (${Math.round(statSync(file).size / 1024)} KB)`);

  // ---- translator ----
  const requests = [];
  const tr = await ctx.newPage();
  tr.on('request', (r) => { if (/^https?:/.test(r.url())) requests.push(r.url()); });
  await tr.goto('file://' + file);
  const t = frameOf(tr);
  await t.locator('h1').waitFor();
  await tab(tr, 'French');
  await t.locator('h1', { hasText: 'Votre panier' }).waitFor();
  assert.equal(await tr.locator('text=Mark labels').count() + await tr.locator('text=In all languages').count() + await tr.locator('text=Add snapshots').count(), 0);
  assert.equal(await tr.locator('.box.todo').count() > 0, true);
  step('translator file opens from disk, with no marking controls');

  // Horizontal arrow for the carousel item that is scrolled away.
  await t.locator('.row').evaluate((e) => { e.scrollIntoView({ block: 'center', behavior: 'instant' }); e.scrollLeft = 0; });
  await tr.locator('.arrow.right').waitFor();
  await tr.click('.arrow.right');
  await tr.waitForFunction(() => document.querySelector('.arrow.right').hidden);
  step('arrows point to off-screen labels and bring them into view');

  await clickOn(tr, t.locator('#lead'));
  const ta = tr.locator('.editor textarea');
  assert.equal(await ta.inputValue(), '');
  await ta.fill('Lisez nos <1>conditions');
  assert.ok(await tr.locator('.editor .warn').isVisible());
  assert.equal(await tr.locator('.box.done').count(), 0, 'still red while typing');
  if (shots) await tr.screenshot({ path: shots + '/translate.png' });
  await ta.fill('Livraison gratuite dès 50 £. Lisez nos <1>conditions de livraison</1> avant de <2>payer</2>.');
  assert.ok(await tr.locator('.editor .warn').isHidden());
  await ta.press('Enter');
  assert.equal(await t.locator('#lead').innerHTML().then((s) => s.replace(/<!--.*?-->/g, '')), 'Livraison gratuite dès 50 £. Lisez nos <a href="http://localhost:8124/terms">conditions de livraison</a> avant de <b>payer</b>.');
  await tr.waitForTimeout(100);
  assert.match(await tr.locator('.progress').textContent(), /1 of 9/);
  assert.ok(await ta.isVisible(), 'moves on to the next label');
  step('filling a label turns it green, keeps its link and moves to the next one');

  for (let i = 0; i < 8; i++) { await tr.waitForTimeout(80); await ta.fill('FR ' + i); await ta.press('Enter'); }
  assert.match(await tr.locator('.progress').textContent(), /9 of 9/);
  assert.equal(await t.locator('#msg').getAttribute('placeholder').then((s) => /^FR/.test(s)), true);
  assert.equal(await t.locator('#s').evaluate((e) => /^FR/.test(e.selectedOptions[0].textContent)), true);
  assert.equal(await tr.locator('.box.todo').count(), 0);

  await clickOn(tr, t.locator('h1'));
  assert.equal(await ta.inputValue(), 'Votre panier');
  await ta.fill('Mon panier'); await ta.press('Enter');
  await tr.locator('.box.changed').waitFor();
  assert.equal(await t.locator('h1').innerText(), 'Mon panier');
  if (shots) await tr.screenshot({ path: shots + '/done.png' });
  step('changing existing text gives an amber border');

  await clickOn(tr, t.locator('header span', { hasText: 'Vélos' }));
  await ta.fill('Bicyclettes');
  await clickOn(tr, t.locator('aside h2')); // straight to another label, without closing first
  await tr.locator('.box.changed').nth(1).waitFor();
  await clickOn(tr, t.locator('header span', { hasText: 'Bicyclettes' }));
  await ta.fill('Cycles'); await tr.click('.editor >> text=Restore original'); await ta.press('Enter');
  assert.equal(await tr.locator('.dot.changed').count(), 1);
  step('restoring the original clears the change');

  // A placeholder stays red until its text really is replaced.
  await tab(tr, 'German');
  await t.locator('h1', { hasText: 'Ihr Warenkorb' }).waitFor();
  await clickOn(tr, t.locator('footer p'));
  await tr.click('.editor >> text=Use current text');
  assert.match(await tr.locator('.editor .warn').textContent(), /stays red while it contains “STRING_PLACEHOLDER”/);
  await ta.press('Enter');
  assert.match(await tr.locator('.progress').textContent(), /0 of 3/);
  await tr.keyboard.press('Escape');
  await clickOn(tr, t.locator('footer p'));
  await ta.fill('Kostenlose Rückgabe'); await ta.press('Enter'); await tr.keyboard.press('Escape');
  assert.match(await tr.locator('.progress').textContent(), /1 of 3/);
  await tab(tr, 'French');
  await t.locator('h1', { hasText: 'Mon panier' }).waitFor();
  step('the translator file carries the list, and a placeholder goes green only once its text is replaced');

  // Comments below the page: saved as typed, per language.
  await tr.click('.notes-head');
  const note = (n) => tr.locator('.notes textarea').nth(n);
  await note(0).pressSequentially('Banner image should say “Soldes d’été”');
  await note(1).fill('second thought');
  assert.equal(await tr.locator('.notes textarea').count(), 3, 'an empty box is always ready');
  await tr.locator('.notes li').nth(1).locator('text=Delete').click(); await tr.click('.notes >> text=Undo');
  assert.equal(await note(1).inputValue(), 'second thought');
  await tr.locator('.notes li').nth(1).locator('text=Delete').click();
  await clickOn(tr, t.locator('h1')); await ta.waitFor();
  await note(1).focus(); assert.ok(await ta.isHidden(), 'the label editor gets out of the way');
  if (shots) await tr.screenshot({ path: shots + '/comments.png' });
  await tab(tr, 'German');
  await tr.waitForFunction(() => /German/.test(document.querySelector('.notes-head').textContent));
  assert.equal(await tr.locator('.notes textarea').count(), 1);
  await tab(tr, 'French');
  await t.locator('h1', { hasText: 'Mon panier' }).waitFor();
  assert.match(await tr.locator('.notes-head').textContent(), /French page \(1\)/);
  step('comments below the page save as typed, can be deleted and restored, and belong to one language');

  await tr.reload();
  await t.locator('h1', { hasText: 'Mon panier' }).waitFor();
  assert.match(await tr.locator('.progress').textContent(), /9 of 9/);
  assert.equal(await note(0).inputValue(), 'Banner image should say “Soldes d’été”');
  step('progress and comments survive a reload (local storage)');

  await tr.evaluate(() => { window.showSaveFilePicker = undefined; });
  dl = tr.waitForEvent('download');
  await tr.click('.bar .primary');
  const saved = path.join(tmp, 'other', 'spoke.html');
  await (await dl).saveAs(saved);
  await tr.evaluate(() => localStorage.clear());
  await tr.goto('file://' + saved);
  await tab(tr, 'French');
  await t.locator('h1', { hasText: 'Mon panier' }).waitFor();
  assert.match(await tr.locator('.progress').textContent(), /9 of 9/);
  assert.equal((await tr.locator('.bar .primary').textContent()), 'Save');
  assert.equal(await note(0).inputValue(), 'Banner image should say “Soldes d’été”');
  assert.equal(await tr.locator('.notes textarea').count(), 2);
  step('Save bakes progress and comments into the file, with local storage empty');

  // Overwrite in place, with a stand-in for the native file handle.
  await tr.evaluate(() => {
    window.log = [];
    const handle = { name: 'spoke.html', requestPermission: async () => 'granted', createWritable: async () => ({ write: async (s) => log.push(s.length), close: async () => log.push('closed') }) };
    window.showSaveFilePicker = async (o) => { log.push(o.suggestedName); return handle; };
  });
  await tr.click('.bar .primary'); await tr.locator('.toast', { hasText: 'Saved.' }).waitFor();
  await tr.waitForTimeout(100); await tr.click('.bar .primary'); await tr.waitForFunction(() => log.length === 5);
  const log = await tr.evaluate(() => log);
  assert.equal(log[0], 'spoke.html'); assert.equal(log[2], 'closed'); assert.equal(typeof log[3], 'number');
  step('second Save overwrites without asking where');
  assert.deepEqual(requests, []);
  step('translator file makes no network requests');

  // ---- back to the author ----
  const chooser = studio.waitForEvent('filechooser'); await studio.click('text=Add snapshots'); await (await chooser).setFiles(saved);
  await frameOf(studio).locator('h1', { hasText: 'Mon panier' }).waitFor();
  assert.match(await studio.locator('.progress').textContent(), /9 of 9/);
  dl = studio.waitForEvent('download');
  await studio.click('text=Download translations (CSV)');
  const csv = readFileSync(await (await dl).path(), 'utf8');
  assert.match(csv, /"Basket","fr","Changed","Votre panier","Mon panier"/);
  assert.match(csv, /"Basket","fr","Comment","","Banner image should say “Soldes d’été”"/);
  assert.ok(!csv.includes('second thought'));
  assert.match(csv, /"Basket","de","Missing","Start a return",""/);
  assert.equal(await studio.locator('.notes textarea').first().inputValue(), 'Banner image should say “Soldes d’été”');
  step('returned file merges into the project with its comments, and exports as CSV');

  // Re-capturing keeps work on unchanged labels.
  const again = await ctx.newPage(); await again.goto(base + 'popup.html');
  const tid = await again.evaluate(async () => (await chrome.tabs.query({ url: 'http://localhost/*' }))[0].id);
  await site.goto('http://localhost:8124/fr/basket'); await site.evaluate(() => { document.querySelector('footer a').textContent = 'Retourner un article'; });
  await again.goto(`${base}popup.html?tab=${tid}`); await again.waitForFunction(() => document.getElementById('lang').value);
  await again.click('#go');
  await studio.locator('.toast', { hasText: '1 marked label no longer' }).waitFor();
  assert.match(await studio.locator('.progress').textContent(), /8 of 8/);
  assert.match(await studio.locator('.notes-head').textContent(), /\(1\)/);
  step('re-capturing a page keeps comments, and the work on labels that did not change');

  assert.deepEqual(errors, []);
  console.log('\nAll passed');
} catch (e) {
  console.error(e, errors);
  process.exitCode = 1;
  if (shots) for (const [i, p] of ctx.pages().entries()) await p.screenshot({ path: `${shots}/fail${i}.png` }).catch(() => {});
} finally { await ctx.close(); server.close(); }
