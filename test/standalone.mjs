// The standalone tool with files saved from Chrome's own "Save as". Run: npm test
import { createRequire } from 'node:module';
import path from 'node:path';
import assert from 'node:assert/strict';
import { serve } from './site.mjs';
const { chromium } = createRequire(import.meta.url)('playwright');

const root = path.resolve(import.meta.dirname, '..');
const shots = process.env.SHOTS;
const step = (m) => console.log('✓', m);
const server = await serve(8125);
const browser = await chromium.launch();
const ctx = await browser.newContext();
ctx.setDefaultTimeout(6000);
const errors = [];
ctx.on('page', (p) => p.on('pageerror', (e) => errors.push(e.stack)));
const frameOf = (p) => p.frameLocator('iframe[style*="visible"]');

try {
  const site = await ctx.newPage();
  // ---- standalone tool with plain "Save as" files ----
  const solo = await ctx.newPage();
  await solo.setViewportSize({ width: 1440, height: 900 });
  await solo.goto('file://' + path.join(root, 'dist/in-context.html'));
  if (shots) await solo.screenshot({ path: shots + '/empty.png' });
  const cdp = await ctx.newCDPSession(site);
  const files = [];
  for (const l of ['en', 'fr']) {
    await site.goto(`http://localhost:8125/${l}/basket`);
    const { data } = await cdp.send('Page.captureSnapshot');
    files.push({ name: `Basket ${l}.mhtml`, mimeType: 'multipart/related', buffer: Buffer.from(data) });
  }
  files.push({ name: 'broken.mhtml', mimeType: 'text/plain', buffer: Buffer.from('') });
  const chooser = solo.waitForEvent('filechooser'); await solo.click('text=Choose files'); await (await chooser).setFiles(files);
  await solo.locator('dialog tbody tr').nth(1).waitFor();
  assert.deepEqual(await solo.locator('dialog tbody input[type=text]').evaluateAll((i) => i.map((x) => x.value)), ['Basket', 'en', 'Basket', 'fr']);
  assert.match(await solo.locator('dialog').innerText(), /Web fonts not included/);
  assert.match(await solo.locator('dialog').innerText(), /Skipped: broken.mhtml/);
  if (shots) await solo.screenshot({ path: shots + '/import.png' });
  await solo.click('dialog >> text=Add >> nth=-1');
  await frameOf(solo).locator('h1', { hasText: 'Your basket' }).waitFor();
  step('standalone tool imports ordinary Save-as files, and reports ones it cannot read');

  assert.deepEqual(errors, []);
  console.log('\nAll passed');
} catch (e) {
  console.error(e, errors);
  process.exitCode = 1;
} finally { await browser.close(); server.close(); }
