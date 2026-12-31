/* The extension popup: names a snapshot, captures it, and queues it for the studio. */
const $ = (id) => document.getElementById(id);
let tab, index = [], waiting = [], pageInfo;

const say = (msg, bad) => { $('status').textContent = msg; $('status').className = bad ? 'hint bad' : 'hint'; };

/* Runs in the page. Chrome's MHTML omits typed form values, shadow-DOM styles,
   canvases, web fonts, external icon sprites and scroll positions, so note them on the
   elements as data-ic-* attributes. unprepare() removes them straight after. */
async function prepare() {
  const roots = [document];
  const cssOf = (sheets) => sheets.map((s) => { try { return [...s.cssRules].map((r) => r.cssText).join('\n'); } catch { return ''; } }).join('\n');
  const sprites = {};
  for (const root of roots) {
    for (const el of root.querySelectorAll('*')) {
      const note = (k, v) => el.setAttribute('data-ic-' + k, v);
      if (el.shadowRoot) {
        roots.push(el.shadowRoot);
        const css = cssOf([...el.shadowRoot.styleSheets, ...el.shadowRoot.adoptedStyleSheets]);
        if (css.trim()) note('css', css);
      }
      if ((el.scrollTop || el.scrollLeft) && el !== document.scrollingElement && el !== document.body) note('scroll', `${el.scrollLeft},${el.scrollTop}`);
      if (el instanceof HTMLInputElement) {
        if (/^(checkbox|radio)$/.test(el.type)) note('checked', el.checked ? '1' : '0');
        else if (!/^(password|file|hidden|submit|button|reset|image)$/.test(el.type) && el.value !== (el.getAttribute('value') || '')) note('value', el.value);
      } else if (el instanceof HTMLTextAreaElement) note('value', el.value);
      else if (el instanceof HTMLSelectElement) note('value', el.selectedIndex);
      else if (el instanceof HTMLImageElement && el.currentSrc) note('src', el.currentSrc);
      else if (el instanceof HTMLCanvasElement) { try { note('canvas', el.toDataURL()); } catch { /* drawn from another site */ } }
      else if (el instanceof HTMLDialogElement && el.matches(':modal')) note('top', 'modal');
      else if (el instanceof SVGUseElement && !el.href.baseVal.startsWith('#') && el.href.baseVal.includes('#')) {
        const url = new URL(el.href.baseVal, document.baseURI);
        const file = url.href.split('#')[0];
        try {
          sprites[file] ??= new DOMParser().parseFromString(await (await fetch(file)).text(), 'image/svg+xml');
          const icon = sprites[file].getElementById(url.hash.slice(1));
          if (icon) note('use', icon.outerHTML);
        } catch { /* icon stays blank */ }
      }
      if (el.popover && el.matches(':popover-open')) note('top', 'popover');
    }
  }

  // Web fonts: whatever the page loaded, plus @font-face rules in use (the resource log can overflow).
  const urls = new Set(performance.getEntriesByType('resource')
    .filter((r) => /\.(woff2?|ttf|otf)([?#]|$)/i.test(r.name) || (r.initiatorType === 'css' && !/\.(png|jpe?g|gif|svg|webp|avif|ico|css)([?#]|$)/i.test(r.name)))
    .map((r) => r.name));
  const tidy = (family, range) => family.replace(/["']/g, '') + '|' + (range || 'U+0-10FFFF').replace(/\s/g, '').toUpperCase();
  const inUse = new Set([...document.fonts].filter((f) => f.status === 'loaded').map((f) => tidy(f.family, f.unicodeRange)));
  const scan = (rules, base) => {
    for (const r of rules) {
      if (r instanceof CSSFontFaceRule) {
        const src = /url\(["']?([^"')]+)/.exec(r.style.getPropertyValue('src'));
        if (src && !src[1].startsWith('data:') && inUse.has(tidy(r.style.getPropertyValue('font-family'), r.style.getPropertyValue('unicode-range')))) urls.add(new URL(src[1], base).href);
      } else try { if (r.cssRules) scan(r.cssRules, base); else if (r.styleSheet) scan(r.styleSheet.cssRules, r.styleSheet.href); } catch { /* another site's stylesheet */ }
    }
  };
  for (const s of document.styleSheets) { try { scan(s.cssRules, s.href || document.baseURI); } catch { /* another site's stylesheet */ } }
  const files = {};
  await Promise.all([...urls].map(async (u) => {
    try {
      const blob = await (await fetch(u, { signal: AbortSignal.timeout(5000) })).blob();
      if (!blob.size || /^(text|image)\//.test(blob.type)) return;
      files[u.split('#')[0]] = await new Promise((ok) => { const fr = new FileReader(); fr.onload = () => ok(fr.result); fr.readAsDataURL(blob); });
    } catch { /* falls back to the next font in the page's list */ }
  }));
  if (Object.keys(files).length) document.documentElement.setAttribute('data-ic-files', JSON.stringify(files));

  const css = cssOf(document.adoptedStyleSheets);
  if (css.trim()) document.documentElement.setAttribute('data-ic-css', css);
}
function unprepare() {
  const roots = [document];
  for (const root of roots) for (const el of root.querySelectorAll('*')) {
    if (el.shadowRoot) roots.push(el.shadowRoot);
    for (const { name } of [...el.attributes]) if (name.startsWith('data-ic-')) el.removeAttribute(name);
  }
}

const inPage = async (func) => (await chrome.scripting.executeScript({ target: { tabId: tab.id }, func }))[0].result;
/* Same page in another language: ignore the host, query and any language segment. */
const samePath = (url) => { try { return new URL(url).pathname.split('/').filter((s) => s && !/^[a-z]{2}([-_][a-z]{2,4})?$/i.test(s)).join('/').toLowerCase(); } catch { return null; } };

function merged() {
  const map = new Map(index.map((p) => [p.name.toLowerCase(), { ...p, langs: [...p.langs], urls: [...p.urls] }]));
  for (const w of waiting) {
    const k = w.name.toLowerCase();
    if (!map.has(k)) map.set(k, { name: w.name, langs: [], urls: [] });
    const p = map.get(k);
    if (!p.langs.includes(w.lang)) p.langs.push(w.lang);
    p.urls.push(w.url);
  }
  return [...map.values()];
}

async function refresh() {
  index = (await kvGet('index')) || [];
  waiting = await dbRun('inbox', 'readonly', (s) => s.getAll());
  const pages = merged();
  $('names').replaceChildren(...pages.map((p) => new Option(p.name)));
  const n = pages.reduce((sum, p) => sum + p.langs.length, 0);
  $('count').textContent = n ? `${n} snapshot${n > 1 ? 's' : ''} of ${pages.length} page${pages.length > 1 ? 's' : ''}` : 'No snapshots yet';
  return pages;
}

function note() {
  const page = merged().find((p) => p.name.toLowerCase() === $('name').value.trim().toLowerCase());
  const lang = normalizeLang($('lang').value);
  if (!page) say('');
  else if (page.langs.includes(lang)) say(`Replaces the ${langName(lang)} snapshot of this page.`);
  else say(`Already have: ${page.langs.map(langName).join(', ')}.`);
}

async function capture(e) {
  e.preventDefault();
  const name = $('name').value.trim(), lang = normalizeLang($('lang').value);
  if (!name || !lang) return;
  $('go').disabled = true;
  say('Saving…');
  try {
    let blob;
    try {
      await inPage(prepare);
      blob = await chrome.pageCapture.saveAsMHTML({ tabId: tab.id });
    } finally { await inPage(unprepare); }
    if (!blob) throw new Error('Chrome returned an empty snapshot');
    await dbRun('inbox', 'readwrite', (s) => s.add({ blob, name, lang, w: pageInfo.w, url: tab.url }));
    new BroadcastChannel('in-context').postMessage('new');
    await refresh();
    say(`Saved “${name}” in ${langName(lang)}.`);
  } catch (err) { say(`Could not save this page: ${err.message}`, true); }
  $('go').disabled = false;
}

async function openStudio() {
  const url = chrome.runtime.getURL('studio.html');
  const [ctx] = await chrome.runtime.getContexts({ contextTypes: ['TAB'], documentUrls: [url] });
  if (ctx) { await chrome.tabs.update(ctx.tabId, { active: true }); await chrome.windows.update(ctx.windowId, { focused: true }); }
  else await chrome.tabs.create({ url });
  window.close();
}

(async () => {
  $('langs').replaceChildren(...COMMON_LANGS.map((c) => new Option(langName(c), c)));
  $('open').addEventListener('click', openStudio);
  $('settings').addEventListener('click', () => chrome.runtime.openOptionsPage());
  $('form').addEventListener('submit', capture);
  $('name').addEventListener('input', note);
  $('lang').addEventListener('input', note);
  const pages = await refresh();
  const forced = +new URLSearchParams(location.search).get('tab');
  tab = forced ? await chrome.tabs.get(forced) : (await chrome.tabs.query({ active: true, currentWindow: true }))[0];
  try {
    pageInfo = await inPage(() => ({ w: innerWidth, lang: document.documentElement.lang, url: location.href, title: document.title }));
  } catch {
    $('go').disabled = true;
    return say('Chrome does not allow snapshots of this page. Open a normal web page and try again.', true);
  }
  const path = samePath(pageInfo.url);
  const known = pages.find((p) => p.urls.some((u) => u && samePath(u) === path));
  $('name').value = known ? known.name : pageInfo.title;
  $('lang').value = normalizeLang(pageInfo.lang);
  note();
  $(known ? 'lang' : 'name').select();
})();
