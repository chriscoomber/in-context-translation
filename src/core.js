/* Snapshot parsing, label detection and file assembly. No UI in here. */

const ASSET = /ic-asset:([a-z0-9]+)/g;
const BLANK = /^[ \t\r\n\f]*$/;
const TAG = /<(\/?)(\d+)(\/?)>/g;

/* ---------- small helpers ---------- */

function hash(str) {
  let a = 0xdeadbeef, b = 0x41c6ce57;
  for (let i = 0; i < str.length; i++) {
    const c = str.charCodeAt(i);
    a = Math.imul(a ^ c, 2654435761);
    b = Math.imul(b ^ c, 1597334677);
  }
  a = Math.imul(a ^ (a >>> 16), 2246822507) ^ Math.imul(b ^ (b >>> 13), 3266489909);
  b = Math.imul(b ^ (b >>> 16), 2246822507) ^ Math.imul(a ^ (a >>> 13), 3266489909);
  return (4294967296 * (2097151 & b) + (a >>> 0)).toString(36);
}

function bytesToB64(bytes) {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return btoa(s);
}
const b64ToBytes = (b64) => Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));

function resolveUrl(url, base) {
  try { return new URL(url, base || undefined).href; } catch { return url; }
}

/* ---------- MHTML ---------- */

function parseHeaders(s, from) {
  const m = /\r?\n\r?\n/g;
  m.lastIndex = from;
  const hit = m.exec(s);
  const end = hit ? hit.index : s.length;
  const headers = {};
  for (const line of s.slice(from, end).replace(/\r?\n[ \t]+/g, ' ').split(/\r?\n/)) {
    const i = line.indexOf(':');
    if (i > 0) headers[line.slice(0, i).trim().toLowerCase()] = line.slice(i + 1).trim();
  }
  return { headers, body: hit ? hit.index + hit[0].length : s.length };
}

function decodeQP(s) {
  s = s.replace(/=[ \t]*\r?\n/g, '');
  const out = new Uint8Array(s.length);
  let n = 0;
  for (let i = 0; i < s.length; i++) {
    if (s[i] === '=' && /^[0-9a-f]{2}$/i.test(s.substr(i + 1, 2))) {
      out[n++] = parseInt(s.substr(i + 1, 2), 16);
      i += 2;
    } else out[n++] = s.charCodeAt(i);
  }
  return out.subarray(0, n);
}

function parseMhtml(bytes) {
  // windows-1252 maps every byte to exactly one character, so string offsets equal byte offsets.
  const s = new TextDecoder('windows-1252').decode(bytes);
  const top = parseHeaders(s, s.search(/\S/));
  const boundary = (/boundary="([^"]+)"/i.exec(top.headers['content-type']) || /boundary=([^;\s]+)/i.exec(top.headers['content-type']) || [])[1];
  if (!boundary) throw new Error('This MHTML file has no part boundary, so it can’t be read.');
  const delim = '--' + boundary;
  const parts = [];
  let at = s.indexOf(delim, top.body);
  while (at >= 0 && s.substr(at + delim.length, 2) !== '--') {
    const next = s.indexOf('\n' + delim, at + delim.length);
    const { headers, body } = parseHeaders(s, s.indexOf('\n', at) + 1);
    let end = next < 0 ? s.length : next;
    if (s[end - 1] === '\r') end--;
    const enc = (headers['content-transfer-encoding'] || '').toLowerCase();
    const type = (headers['content-type'] || '').toLowerCase();
    parts.push({
      mime: type.split(';')[0].trim(),
      charset: (/charset="?([^";\s]+)/.exec(type) || [])[1],
      location: headers['content-location'] || '',
      cid: (headers['content-id'] || '').replace(/^<|>$/g, ''),
      b64: enc === 'base64' ? s.slice(body, end).replace(/\s+/g, '') : null,
      raw: enc === 'base64' ? null : enc === 'quoted-printable' ? decodeQP(s.slice(body, end)) : bytes.subarray(body, end),
    });
    at = next < 0 ? -1 : next + 1;
  }
  return { url: top.headers['snapshot-content-location'] || '', parts };
}

function partText(part) {
  const bytes = part.raw || b64ToBytes(part.b64);
  let cs = part.charset;
  if (!cs) {
    const head = new TextDecoder('windows-1252').decode(bytes.subarray(0, 2048));
    cs = (/charset=["']?([\w-]+)/i.exec(head) || [])[1] || 'utf-8';
  }
  try { return new TextDecoder(cs).decode(bytes); } catch { return new TextDecoder().decode(bytes); }
}

/* ---------- importing a snapshot ---------- */

/* Turns an .mhtml / .html file into one inert HTML string. Images, fonts and
   stylesheets move into a content-addressed table, so the French and German
   versions of a page share a single copy of each. */
function importSnapshot(bytes) {
  const head = new TextDecoder('windows-1252').decode(bytes.subarray(0, 4096));
  const isMhtml = /^content-type:\s*multipart\/related/im.test(head);
  const parsed = isMhtml
    ? parseMhtml(bytes)
    : { url: '', parts: [{ mime: 'text/html', location: '', cid: '', raw: bytes, b64: null }] };
  const root = parsed.parts.find((p) => p.mime === 'text/html' || p.mime === 'application/xhtml+xml');
  if (!root) throw new Error('There is no web page in this file.');

  const byUrl = new Map();
  for (const p of parsed.parts) {
    if (p.location) byUrl.set(p.location, p);
    if (p.cid) byUrl.set('cid:' + p.cid, p);
  }
  const ctx = { byUrl, assets: {}, done: new Map(), missing: 0, fonts: 0, noFonts: 0 };
  const doc = new DOMParser().parseFromString(partText(root), 'text/html');
  const base = root.location || parsed.url;
  try {
    // Fonts the extension fetched, since Chrome leaves them out.
    for (const [u, d] of Object.entries(JSON.parse(doc.documentElement.getAttribute('data-ic-files') || '{}'))) {
      const m = /^data:([^;,]*)[^,]*;base64,(.*)$/.exec(d);
      if (m && !byUrl.has(u)) byUrl.set(u, { mime: m[1] || 'font/woff2', b64: m[2] });
    }
  } catch { /* carry on without them */ }
  doc.documentElement.removeAttribute('data-ic-files');
  const lang = doc.documentElement.lang || '';
  const title = doc.title.trim();
  cleanDocument(doc, base, ctx);
  const units = {};
  markUnits(doc.body, 'body', units);
  if (!Object.keys(units).length) throw new Error('No text was found in this page. It may have been saved before it finished loading.');
  return { html: doc.documentElement.outerHTML, assets: ctx.assets, units, title, lang, url: /^https?:/.test(base) ? base : '', missing: ctx.missing, noFonts: ctx.noFonts > 0 && !ctx.fonts };
}

function addAsset(ctx, mime, data) {
  const id = hash(mime + (data.b || data.s));
  ctx.assets[id] = { m: mime, ...data };
  return 'ic-asset:' + id;
}

/* Returns a token for a URL, or null when the file doesn't contain it. */
function assetFor(url, base, ctx) {
  if (!url) return null;
  if (/^data:/i.test(url)) {
    const m = /^data:([^;,]*)[^,]*;base64,([\s\S]+)$/i.exec(url);
    return m && m[2].length > 400 ? addAsset(ctx, m[1], { b: m[2].replace(/\s+|%0A/gi, '') }) : url;
  }
  const [clean, frag] = resolveUrl(url.trim(), base).split('#');
  const part = ctx.byUrl.get(clean);
  if (!part) return null;
  if (!ctx.done.has(clean)) {
    ctx.done.set(clean, null); // guards against stylesheets that import each other
    ctx.done.set(clean, part.mime === 'text/css'
      ? addAsset(ctx, 'text/css', { s: rewriteCss(partText(part), /^cid:/.test(clean) ? base : clean, ctx) })
      : addAsset(ctx, part.mime, { b: part.b64 || bytesToB64(part.raw) }));
  }
  const token = ctx.done.get(clean);
  return token && frag ? token + '#' + frag : token;
}

function rewriteCss(css, base, ctx) {
  return css
    .replace(/@import\s+(["'])(.*?)\1/gi, (all, q, u) => `@import url("${u}")`)
    .replace(/url\(\s*(?:"([^"]*)"|'([^']*)'|([^)'"]*))\s*\)/gi, (all, a, b, c) => {
      const url = a ?? b ?? c ?? '';
      if (!url || url[0] === '#') return all;
      const token = assetFor(url, base, ctx);
      if (/\.(woff2?|ttf|otf)([?#]|$)/i.test(url)) ctx[token ? 'fonts' : 'noFonts']++;
      return token && token !== url ? `url("${token}")` : all;
    })
    // Custom elements never upgrade in a snapshot; don't let pages hide them.
    .replace(/:not\(:defined\)/g, ':not(*)');
}

const allRoots = (root) => {
  const out = [root];
  for (const t of root.querySelectorAll('template')) if (t.hasAttribute('shadowrootmode')) out.push(...allRoots(t.content));
  return out;
};

function cleanDocument(doc, base, ctx) {
  const fixTemplates = (root) => {
    for (const t of root.querySelectorAll('template')) {
      const mode = t.getAttribute('shadowmode');
      if (mode) { t.removeAttribute('shadowmode'); t.setAttribute('shadowrootmode', mode); }
      if (t.hasAttribute('shadowrootmode')) fixTemplates(t.content);
      else t.remove();
    }
  };
  const baseEl = doc.querySelector('base[href]');
  if (baseEl) base = resolveUrl(baseEl.getAttribute('href'), base);
  fixTemplates(doc);

  for (const root of allRoots(doc)) {
    // Styles Chrome leaves out of MHTML, recorded by the extension.
    for (const el of root.querySelectorAll('[data-ic-css]')) {
      const style = doc.createElement('style');
      style.textContent = rewriteCss(el.getAttribute('data-ic-css'), base, ctx).replace(/<\//g, '<\\/');
      if (el === doc.documentElement) doc.head.append(style);
      else el.querySelector(':scope > template[shadowrootmode]')?.content.prepend(style);
      el.removeAttribute('data-ic-css');
    }
  }

  for (const root of allRoots(doc)) {
    root.querySelectorAll('script,noscript,base,meta,object,embed,applet,frame,link:not([rel~="stylesheet" i])').forEach((e) => e.remove());
    const comments = [];
    const walker = doc.createTreeWalker(root, NodeFilter.SHOW_COMMENT);
    while (walker.nextNode()) comments.push(walker.currentNode);
    comments.forEach((c) => c.remove());

    for (const el of root.querySelectorAll('picture')) {
      const img = el.querySelector('img');
      const best = [...el.querySelectorAll('source')].flatMap((s) => srcsetUrls(s.getAttribute('srcset')));
      if (img) img.setAttribute('data-ic-try', JSON.stringify(best));
      el.querySelectorAll('source').forEach((s) => s.remove());
    }
    for (const el of root.querySelectorAll('*')) cleanElement(el, base, ctx, doc);
    root.normalize();
  }
}

const srcsetUrls = (v) => (v || '').split(/,\s+|\s+[\d.]+[wx],?\s*/).map((s) => s.trim()).filter(Boolean);

function cleanElement(el, base, ctx, doc) {
  const take = (name) => { const v = el.getAttribute(name); el.removeAttribute(name); return v; };
  for (const { name, value } of [...el.attributes]) {
    if (/^on/i.test(name) || /^(autofocus|autoplay|inert|nonce|integrity|crossorigin|loading|ping)$/i.test(name)) el.removeAttribute(name);
    else if (/^\s*javascript:/i.test(value)) el.setAttribute(name, '#');
  }
  if (el.hasAttribute('style')) {
    const v = el.getAttribute('style');
    if (/url\(/i.test(v)) el.setAttribute('style', rewriteCss(v, base, ctx));
  }

  switch (el.localName) {
    case 'link': {
      const token = assetFor(el.getAttribute('href'), base, ctx);
      if (token) el.setAttribute('href', token);
      else { ctx.missing++; el.remove(); }
      break;
    }
    case 'style':
      el.textContent = rewriteCss(el.textContent, base, ctx);
      break;
    case 'img': {
      const tries = [take('data-ic-src'), ...JSON.parse(take('data-ic-try') || '[]'), el.getAttribute('src'), ...srcsetUrls(take('srcset'))];
      el.removeAttribute('sizes');
      const token = tries.reduce((hit, u) => hit || assetFor(u, base, ctx), null);
      if (token) el.setAttribute('src', token);
      else if (el.getAttribute('src')) ctx.missing++;
      break;
    }
    case 'image': case 'use':
      for (const n of ['href', 'xlink:href']) {
        const v = el.getAttribute(n);
        const token = v && v[0] !== '#' && assetFor(v, base, ctx);
        if (token) el.setAttribute(n, token);
      }
      if (el.hasAttribute('data-ic-use')) {
        const src = new DOMParser().parseFromString(`<svg>${take('data-ic-use')}</svg>`, 'text/html').querySelector('svg > *');
        if (src) {
          src.querySelectorAll('script,foreignObject').forEach((e) => e.remove());
          const defs = doc.createElementNS('http://www.w3.org/2000/svg', 'defs');
          defs.append(doc.importNode(src, true));
          el.before(defs);
          el.removeAttribute('xlink:href');
          el.setAttribute('href', '#' + src.id);
        }
      }
      break;
    case 'video': case 'audio': {
      const token = assetFor(el.getAttribute('poster'), base, ctx);
      if (token) el.setAttribute('poster', token);
      el.removeAttribute('src');
      el.querySelectorAll('source,track').forEach((e) => e.remove());
      break;
    }
    case 'iframe': {
      const part = ctx.byUrl.get(el.getAttribute('src') || '') || ctx.byUrl.get(resolveUrl(el.getAttribute('src') || '', base));
      const inline = el.getAttribute('srcdoc');
      let html = '';
      if (part?.mime === 'text/html' && !part.busy) {
        part.busy = true;
        const inner = new DOMParser().parseFromString(partText(part), 'text/html');
        cleanDocument(inner, part.location || base, ctx);
        html = inner.documentElement.outerHTML;
        part.busy = false;
      } else if (inline) {
        const inner = new DOMParser().parseFromString(inline, 'text/html');
        cleanDocument(inner, base, ctx);
        html = inner.documentElement.outerHTML;
      }
      el.removeAttribute('src');
      el.setAttribute('srcdoc', html);
      el.setAttribute('sandbox', '');
      break;
    }
    case 'canvas': {
      const data = take('data-ic-canvas');
      if (!data) break;
      const img = doc.createElement('img');
      for (const a of el.attributes) if (!/^(width|height)$/.test(a.name)) img.setAttribute(a.name, a.value);
      img.setAttribute('width', el.getAttribute('width') || 300);
      img.setAttribute('height', el.getAttribute('height') || 150);
      img.setAttribute('src', assetFor(data, base, ctx));
      el.replaceWith(img);
      break;
    }
    case 'input': case 'textarea': case 'select': {
      const checked = take('data-ic-checked'), value = take('data-ic-value');
      if (/^password$/i.test(el.getAttribute('type'))) { el.removeAttribute('value'); break; }
      if (checked !== null) el.toggleAttribute('checked', checked === '1');
      if (value === null) break;
      if (el.localName === 'input') el.setAttribute('value', value);
      else if (el.localName === 'textarea') el.textContent = value;
      else [...el.querySelectorAll('option')].forEach((o, i) => o.toggleAttribute('selected', i === +value));
      break;
    }
    case 'meta': el.remove(); break;
  }
}

/* ---------- finding labels ---------- */

const INLINE = new Set('a abbr acronym b bdi bdo big br cite code data del dfn em font i img ins kbd mark nobr output picture q ruby rp rt s samp small span strike strong sub sup svg time tt u var wbr canvas'.split(' '));
const SKIP = new Set('script style noscript iframe svg math object head video audio canvas img br wbr'.split(' '));

function isInline(node) {
  if (node.nodeType === 3) return true;
  if (node.nodeType !== 1) return false;
  if (node.localName === 'svg') return true;
  if (!INLINE.has(node.localName) && !node.localName.includes('-')) return false;
  return ![...node.children].some((c) => c.localName === 'template' || !isInline(c));
}
const hasText = (n) => n.localName !== 'svg' && !BLANK.test(n.textContent);

/* A label is a run of inline content that reads as one phrase, so
   "Read our <a>terms</a> first" is one label rather than three fragments.
   Labels are delimited by comments, which no stylesheet can see. The id depends
   only on position and text, so re-capturing a page keeps existing work. */
function markUnits(parent, path, units) {
  const doc = parent.ownerDocument;
  const seen = {};
  let run = [], runNo = 0;

  const pathOf = (el) => {
    const n = (seen[el.localName] = (seen[el.localName] || 0) + 1);
    const stable = /^(div|section|main|header|footer|nav|form|aside|ul|dialog)$/.test(el.localName) && /^[a-z][a-z_-]*$/i.test(el.id);
    return stable ? '#' + el.id : `${path}>${el.localName}${n}`;
  };
  const register = (key, text) => {
    let id = 'u' + hash(key + '\n' + text);
    while (units[id]) id += 'x';
    units[id] = { k: hash(key), t: text };
    return id;
  };
  const flush = () => {
    const nodes = run.map((n) => ({ n, path: n.nodeType === 1 ? pathOf(n) : null }));
    run = [];
    const direct = nodes.filter(({ n }) => n.nodeType === 3).map(({ n }) => n.data).join('');
    const phrase = /\p{L}/u.test(direct) || (/\p{N}/u.test(direct) && !nodes.some(({ n }) => n.nodeType === 1 && hasText(n)));
    if (!phrase) {
      for (const { n, path: p } of nodes) if (n.nodeType === 1) visit(n, p);
      return;
    }
    while (!hasText(nodes[0].n)) nodes.shift();
    while (!hasText(nodes.at(-1).n)) nodes.pop();
    const { text } = toTagged(nodes.map((x) => x.n));
    const id = register(`${path}/${runNo++}`, text);
    parent.insertBefore(doc.createComment('ic:' + id), nodes[0].n);
    parent.insertBefore(doc.createComment('/ic'), nodes.at(-1).n.nextSibling);
  };
  const visit = (el, p) => {
    const tag = el.localName;
    if (tag === 'template') { if (el.hasAttribute('shadowrootmode')) markUnits(el.content, p, units); return; }
    if (tag === 'input' || tag === 'textarea') {
      const attr = /^(submit|button|reset)$/i.test(el.type) ? 'value' : 'placeholder';
      const v = el.getAttribute(attr);
      if (v && v.trim()) el.setAttribute('data-ic-a', `${attr}:${register(p + '@' + attr, v)}`);
      return;
    }
    if (tag === 'select') {
      const opts = [...el.querySelectorAll('option')];
      const i = Math.max(0, opts.findIndex((o) => o.hasAttribute('selected')));
      if (opts[i]) markUnits(opts[i], `${p}>option${i}`, units);
      return;
    }
    if (!SKIP.has(tag)) markUnits(el, p, units);
  };

  for (const child of [...parent.childNodes]) {
    if (isInline(child)) run.push(child);
    else { if (run.length) flush(); if (child.nodeType === 1) visit(child, pathOf(child)); }
  }
  if (run.length) flush();
}

/* ---------- text with numbered tags ---------- */

/* Nodes → "Read our <1>terms</1>". Line breaks become newlines. */
function toTagged(nodes) {
  const els = [];
  let out = '';
  const visit = (n) => {
    if (n.nodeType === 3) out += n.data.replace(/[ \t\r\n\f]+/g, ' ');
    else if (n.nodeType !== 1) return;
    else if (n.localName === 'br') out += '\n';
    else {
      const i = els.push(n);
      if (!hasText(n)) out += `<${i}/>`;
      else { out += `<${i}>`; n.childNodes.forEach(visit); out += `</${i}>`; }
    }
  };
  nodes.forEach(visit);
  return { text: out.replace(/ *\n */g, '\n').trim(), els };
}

/* The reverse, reusing copies of the page's own links, bold text and icons. */
function fromTagged(str, els, doc) {
  const frag = doc.createDocumentFragment();
  const stack = [{ i: 0, node: frag }];
  const text = (s) => s.split('\n').forEach((line, i) => {
    const to = stack.at(-1).node;
    if (i) to.append(doc.createElement('br'));
    if (line) to.append(line);
  });
  let last = 0;
  for (const m of str.matchAll(TAG)) {
    const i = +m[2], src = els[i - 1];
    if (!src) continue;
    text(str.slice(last, m.index));
    last = m.index + m[0].length;
    if (m[1]) {
      const at = stack.findLastIndex((s) => s.i === i);
      if (at > 0) stack.length = at;
    } else {
      const atomic = !hasText(src);
      const copy = src.cloneNode(atomic);
      stack.at(-1).node.append(copy);
      if (!atomic && !m[3]) stack.push({ i, node: copy });
    }
  }
  text(str.slice(last));
  return frag;
}

const plain = (s) => s.replace(TAG, '');
const tagNumbers = (s) => [...new Set([...s.matchAll(TAG)].map((m) => +m[2]))];
/* Tags that are gone or left open in a translation. */
function brokenTags(src, value) {
  const count = (re) => (value.match(re) || []).length;
  return tagNumbers(src).filter((n) => {
    if (src.includes(`<${n}/>`)) return !value.includes(`<${n}/>`);
    const open = count(new RegExp(`<${n}>`, 'g'));
    return !open || open !== count(new RegExp(`</${n}>`, 'g'));
  });
}

/* ---------- assembling files ---------- */

/* Asset tokens → data: URIs. */
function makeExpander(assets) {
  const memo = new Map();
  const uri = (id) => {
    if (memo.has(id)) return memo.get(id);
    memo.set(id, 'data:,');
    const a = assets[id];
    const out = !a ? 'data:,' : a.s !== undefined
      ? `data:text/css;charset=utf-8;base64,${bytesToB64(new TextEncoder().encode(expand(a.s)))}`
      : `data:${/^[\w.+/-]+$/.test(a.m) ? a.m : 'application/octet-stream'};base64,${a.b}`;
    memo.set(id, out);
    return out;
  };
  const expand = (s) => s.replace(ASSET, (_, id) => uri(id));
  return expand;
}

function usedAssets(pages, assets) {
  const keep = {};
  const scan = (s) => {
    for (const [, id] of s.matchAll(ASSET)) {
      if (keep[id] || !assets[id]) continue;
      keep[id] = assets[id];
      if (assets[id].s) scan(assets[id].s);
    }
  };
  for (const p of pages) for (const s of Object.values(p.snaps)) scan(s.html);
  return keep;
}

/* The one place that knows what a finished single-file page looks like. */
function assemble({ title, css, js, data }) {
  const esc = (s) => s.replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));
  return [
    '<!doctype html>\n<html lang="en"><head><meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width,initial-scale=1">',
    '<title>', esc(title), '</title><style id="ic-css">', css, '</style></head><body><div id="ic-app"></div>\n',
    '<script type="application/json" id="ic-data">', JSON.stringify(data).replace(/</g, '\\u003c'), '</', 'script>\n',
    '<script id="ic-js">', js, '</', 'script></body></html>\n',
  ].join('');
}

/* ---------- languages ---------- */

const COMMON_LANGS = 'en en-GB en-US fr fr-CA de es es-MX pt pt-BR it nl pl sv da nb fi is cs sk sl hr sr hu ro bg el tr uk ru et lv lt ga cy ca eu gl he ar fa ur hi bn ta te mr gu pa th vi id ms fil ja ko zh-Hans zh-Hant sw'.split(' ');
const langNames = new Intl.DisplayNames(['en'], { type: 'language' });
function langName(code) {
  try { return langNames.of(code) || code; } catch { return code; }
}
/* Accepts "fr", "fr_FR" or "French". */
function normalizeLang(input) {
  const s = (input || '').trim();
  const named = COMMON_LANGS.find((c) => langName(c).toLowerCase() === s.toLowerCase());
  if (named) return named;
  if (!/^[a-z]{2,3}([-_][a-z0-9]+)*$/i.test(s)) return s;
  try { return Intl.getCanonicalLocales(s.replace(/_/g, '-'))[0]; } catch { return s; }
}
