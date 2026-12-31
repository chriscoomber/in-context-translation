/* The UI, in two roles: the "studio" (add snapshots, mark labels, create the
   file) and the "package" sent to translators (view, fill in, edit, save). */

const embedded = JSON.parse(document.getElementById('ic-data')?.textContent || 'null');
const isStudio = !embedded;

const UNTITLED = 'Untitled project';
const blankProject = () => ({ v: 1, id: 'p' + crypto.getRandomValues(new Uint32Array(2)).join(''), name: UNTITLED, pages: [], assets: {}, marks: {}, edits: {}, comments: {}, savedAt: 0 });
let P = { ...blankProject(), ...embedded };
let mode = isStudio ? 'select' : 'translate';
let cur = { page: null, lang: null };
let widthOverride = 0;
let markEverywhere = false;
let frame = null;      // the snapshot on screen
let hoverId = null;
let sel = null;        // id of the label open in the editor
let flash = { id: null, until: 0 };
const frames = new Map();

/* ---------- DOM helpers ---------- */

const ui = {
  side: h('aside', { class: 'side' }),
  bar: h('header', { class: 'bar' }),
  stage: h('main', { class: 'stage' }),
  view: h('div', { class: 'view' }),
  marks: h('div', { class: 'marks' }),
  editor: h('section', { class: 'editor', hidden: true, 'aria-label': 'Translate label' }),
  empty: h('div', { class: 'empty', hidden: true }),
  notes: h('section', { class: 'notes', hidden: true, 'aria-label': 'Comments' }),
  toast: h('div', { class: 'toast', role: 'status' }),
};
ui.stage.append(ui.view, ui.marks, ui.empty, ui.editor);
document.getElementById('ic-app').append(ui.side, h('div', { class: 'main' }, ui.bar, ui.stage, ui.notes), ui.toast);

let toastTimer;
function toast(msg, ms = 5000) {
  ui.toast.textContent = msg;
  ui.toast.classList.add('on');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => ui.toast.classList.remove('on'), ms);
}

/* A modal form. Resolves to true (confirmed) or false. */
function dialog(title, body, okLabel, check = () => true) {
  return new Promise((done) => {
    const d = h('dialog', { class: 'dialog' });
    const form = h('form', { method: 'dialog', onsubmit: (e) => { e.preventDefault(); if (check()) { d.close('ok'); } } },
      h('h2', {}, title), body,
      h('div', { class: 'row end' },
        h('button', { type: 'button', class: 'btn', onclick: () => d.close('') }, 'Cancel'),
        h('button', { type: 'submit', class: 'btn primary' }, okLabel)));
    d.append(form);
    d.addEventListener('close', () => { d.remove(); done(d.returnValue === 'ok'); });
    document.body.append(d);
    d.showModal();
  });
}
async function askText(title, value, okLabel) {
  const input = h('input', { type: 'text', value, required: true, 'aria-label': title });
  return (await dialog(title, input, okLabel)) ? input.value.trim() : null;
}

/* ---------- project state ---------- */

const pageOf = (id) => P.pages.find((p) => p.id === id);
const snapAt = (pid, lang) => pageOf(pid)?.snaps[lang];
const keyOf = (pid, lang) => pid + '|' + lang;
const curKey = () => keyOf(cur.page, cur.lang);
const curSnap = () => snapAt(cur.page, cur.lang);
const editOf = (key, id) => { const e = P.edits[key]?.[id]; return e && e.v !== null ? e : null; };

/* Text containing one of these is untranslated by definition, so it's requested
   without anyone marking it. The studio reads them from settings; a translator
   file carries the list it was created with. */
let triggers = embedded?.triggers ?? DEFAULT_TRIGGERS;
const triggerIn = (text) => triggers.find((t) => plain(text).includes(t));
let placeholderCache = new WeakMap();
function placeholdersIn(snap) {
  if (!snap) return new Set();
  if (!placeholderCache.has(snap)) placeholderCache.set(snap, new Set(Object.keys(snap.units).filter((id) => triggerIn(snap.units[id].t))));
  return placeholderCache.get(snap);
}
/* marks: 1 = marked by hand, 0 = cleared by hand, absent = up to the triggers */
const isMarked = (key, id) => { const m = P.marks[key]?.[id]; return m === undefined ? placeholdersIn(snapAt(...key.split('|'))).has(id) : !!m; };

/* todo = red, done = green, changed = amber, null = plain text */
function statusOf(key, id) {
  const e = editOf(key, id);
  if (isMarked(key, id)) return e && !e.draft && !triggerIn(e.v) ? 'done' : 'todo';
  return e ? 'changed' : null;
}
function labelsOf(pid, lang) {
  const key = keyOf(pid, lang);
  const ids = new Set([...placeholdersIn(snapAt(pid, lang)), ...Object.keys(P.marks[key] || {}), ...Object.keys(P.edits[key] || {})]);
  return Object.keys(snapAt(pid, lang)?.units || {}).filter((id) => ids.has(id)).map((id) => ({ id, status: statusOf(key, id) })).filter((x) => x.status);
}
function countsOf(pid, lang) {
  const c = { todo: 0, done: 0, changed: 0 };
  for (const l of labelsOf(pid, lang)) c[l.status]++;
  return c;
}
const everySnap = () => P.pages.flatMap((p) => Object.keys(p.snaps).map((lang) => ({ pid: p.id, lang })));
/* Comments are kept per page and language; a deleted one stays as v: null so that merging can't revive it. */
const commentsOf = (key) => Object.entries(P.comments[key] || {}).filter(([, c]) => c.v !== null).sort((a, b) => a[1].made - b[1].made);
const unsavedCount = () => [P.edits, P.comments].flatMap(Object.values).flatMap(Object.values).filter((e) => e.at > P.savedAt).length;

const kIndex = new WeakMap();
function byPlace(snap, k) {
  if (!kIndex.has(snap)) kIndex.set(snap, new Map(Object.entries(snap.units).map(([id, u]) => [u.k, id])));
  return kIndex.get(snap).get(k);
}

/* Newest wins, entry by entry. */
function mergeWork(from) {
  for (const kind of ['edits', 'comments']) for (const [key, group] of Object.entries(from?.[kind] || {})) {
    const mine = (P[kind][key] ||= {});
    for (const [id, e] of Object.entries(group)) if (!mine[id] || e.at > mine[id].at) mine[id] = e;
  }
}

/* ---------- persistence ---------- */

const LS = 'in-context:' + P.id;
let storageWarned = false;
function readLocal() {
  try { return JSON.parse(localStorage.getItem(LS) || 'null'); } catch { return null; }
}
let persistTimer;
function persist() {
  if (isStudio) {
    clearTimeout(persistTimer);
    persistTimer = setTimeout(persistNow, 300);
    return;
  }
  mergeWork(readLocal()); // another tab may have written since
  try { localStorage.setItem(LS, JSON.stringify({ edits: P.edits, comments: P.comments, cur })); } catch {
    if (!storageWarned) toast('This browser is not keeping your progress. Click Save before you close the page.', 12000);
    storageWarned = true;
  }
}
function persistNow() {
  clearTimeout(persistTimer);
  const { pages, assets, ...light } = P;
  return kvSet('light', { ...light, cur }).catch(storeFailed);
}
/* Snapshots are large, so they're stored apart from the frequently changing work. */
async function persistPages() {
  P.assets = usedAssets(P.pages, P.assets);
  try {
    await kvSet('heavy', { id: P.id, pages: P.pages, assets: P.assets });
    await kvSet('index', P.pages.map((p) => ({ name: p.name, langs: Object.keys(p.snaps), urls: Object.values(p.snaps).map((s) => s.url) })));
    await persistNow();
  } catch (e) { storeFailed(e); }
}
const storeFailed = (e) => toast(`Could not store the project in this browser (${e?.name || 'error'}). Create the translator file now to keep your work.`, 12000);

/* ---------- showing a snapshot ---------- */

const PRELUDE = `<!doctype html><meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'none'; style-src 'unsafe-inline' data:; img-src data: blob:; font-src data:; media-src data:; form-action 'none'; base-uri 'none'">
<style>*{pointer-events:auto!important}html,body *{cursor:default!important}html[data-ic-hover] *{cursor:pointer!important}</style>`;

let expander = null;
const expand = (s) => (expander ||= makeExpander(P.assets))(s);
function dropFrames() {
  for (const f of frames.values()) f.el.remove();
  frames.clear();
  frame = null;
  expander = null;
}

async function loadFrame(key, snap) {
  const el = h('iframe', { title: 'Page snapshot', sandbox: 'allow-same-origin allow-scripts' });
  // allow-scripts only lets this page's own listeners run in Safari; the policy above blocks all page script.
  const f = { key, el, snap, units: new Map(), seen: performance.now() };
  el.style.visibility = 'hidden';
  await new Promise((ok) => {
    el.addEventListener('load', ok, { once: true });
    el.srcdoc = PRELUDE + expand(snap.html);
    ui.view.append(el);
    layoutFrame(f);
  });
  f.doc = el.contentDocument;
  if (!f.doc) return null; // removed while loading
  indexUnits(f, f.doc);
  for (const id of f.units.keys()) paint(f, id);
  for (const root of liveRoots(f.doc)) {
    for (const d of root.querySelectorAll('[data-ic-top]')) {
      try {
        if (d.getAttribute('data-ic-top') === 'modal') { d.removeAttribute('open'); d.showModal(); } else d.showPopover();
      } catch { /* leave it as captured */ }
    }
    for (const s of root.querySelectorAll('[data-ic-scroll]')) [s.scrollLeft, s.scrollTop] = s.getAttribute('data-ic-scroll').split(',').map(Number);
  }
  listen(f);
  return f;
}

function* liveRoots(root) {
  yield root;
  for (const el of root.querySelectorAll('*')) if (el.shadowRoot) yield* liveRoots(el.shadowRoot);
}

function indexUnits(f, doc) {
  for (const root of liveRoots(doc)) {
    // Browsers without declarative shadow DOM leave the template behind; attach it here.
    for (const t of root.querySelectorAll('template[shadowrootmode]')) {
      if (t.parentElement?.shadowRoot) continue;
      try { t.parentElement.attachShadow({ mode: 'open' }).append(t.content); t.remove(); } catch { /* not a valid host */ }
    }
    const w = doc.createTreeWalker(root, NodeFilter.SHOW_COMMENT);
    while (w.nextNode()) {
      const start = w.currentNode;
      if (!start.data.startsWith('ic:')) continue;
      const nodes = [];
      let end = start.nextSibling;
      while (end && !(end.nodeType === 8 && end.data === '/ic')) { nodes.push(end); end = end.nextSibling; }
      if (!end) continue;
      const all = nodes.map((n) => n.textContent).join('');
      f.units.set(start.data.slice(3), {
        el: start.parentNode.nodeType === 1 ? start.parentNode : start.parentNode.host,
        start, end, els: toTagged(nodes).els,
        orig: nodes.map((n) => n.cloneNode(true)),
        lead: /^[ \t\r\n\f]*/.exec(all)[0], trail: /[ \t\r\n\f]*$/.exec(all)[0],
      });
    }
    for (const el of root.querySelectorAll('[data-ic-a]')) {
      const [attr, id] = el.getAttribute('data-ic-a').split(':');
      f.units.set(id, { el, attr });
    }
  }
}

/* Puts a label's current text (translated or original) into the page. */
function paint(f, id) {
  const u = f.units.get(id);
  if (!u) return;
  const e = editOf(f.key, id);
  if (!e && !u.painted) return;
  u.painted = !!e;
  if (u.attr) {
    const v = e ? e.v : f.snap.units[id].t;
    u.el.setAttribute(u.attr, v);
    return;
  }
  while (u.start.nextSibling !== u.end) u.start.nextSibling.remove();
  if (e) u.end.before(u.lead, fromTagged(e.v, u.els, f.doc), u.trail);
  else u.end.before(...u.orig.map((n) => n.cloneNode(true)));
}

function layoutFrame(f) {
  const W = ui.stage.clientWidth, H = ui.stage.clientHeight;
  const w = widthOverride || f.snap.w || 1440;
  const scale = Math.min(1, W / w);
  f.scale = scale;
  f.w = w;
  f.h = H / scale;
  f.left = Math.max(0, (W - w * scale) / 2);
  Object.assign(f.el.style, { width: w + 'px', height: f.h + 'px', transform: `scale(${scale})`, left: f.left + 'px' });
}

let showing = 0;
async function show(pid, lang, { focus, edit } = {}) {
  closeEditor();
  const turn = ++showing;
  const page = pageOf(pid) || P.pages[0];
  if (!page) { cur = { page: null, lang: null }; dropFrames(); renderChrome(); renderNotes(); return; }
  const langs = Object.keys(page.snaps);
  if (!langs.includes(lang)) lang = langs[0];
  const samePage = cur.page === page.id && frame;
  const scroll = samePage ? frame.doc.defaultView.scrollY : 0;
  cur = { page: page.id, lang };
  hoverId = null;
  persist();
  renderChrome();
  renderNotes();
  const key = curKey(), snap = curSnap();
  let f = frames.get(key);
  if (!f) {
    ui.stage.classList.add('loading');
    f = await loadFrame(key, snap);
    if (!f) return;
    if (turn !== showing) { f.el.remove(); return; }
    frames.set(key, f);
    if (frames.size > 6) {
      const old = [...frames.values()].filter((x) => x !== f).sort((a, b) => a.seen - b.seen)[0];
      old.el.remove();
      frames.delete(old.key);
    }
  }
  ui.stage.classList.remove('loading');
  f.seen = performance.now();
  frame = f;
  for (const x of frames.values()) x.el.style.visibility = x === f ? 'visible' : 'hidden';
  layoutFrame(f);
  if (samePage) f.doc.defaultView.scrollTo({ top: scroll, behavior: 'instant' });
  if (focus) goTo(focus, { edit });
}

/* ---------- finding labels on screen ---------- */

function rectOf(f, u) {
  if (u.start) {
    const r = f.doc.createRange();
    r.setStartAfter(u.start);
    r.setEndBefore(u.end);
    const box = r.getBoundingClientRect();
    if (box.width && box.height) return box;
    return u.el.closest('select')?.getBoundingClientRect() || box;
  }
  return u.el.getBoundingClientRect();
}

const upFrom = (el) => el.assignedSlot || el.parentElement || el.getRootNode().host;
/* Scrolling panels and carousels that can cut a label off. */
function clippersOf(f, u) {
  if (u.clips) return u.clips;
  const win = f.doc.defaultView;
  u.clips = [];
  for (let el = u.el; el && el !== f.doc.body && el !== f.doc.documentElement; el = upFrom(el)) {
    const cs = win.getComputedStyle(el);
    if (cs.overflowX !== 'visible' || cs.overflowY !== 'visible') u.clips.push(el);
    if (cs.position === 'fixed') break;
  }
  return u.clips;
}

/* → { box } when visible, { dir, at } when off screen, null when not displayed */
function place(f, id) {
  const u = f.units.get(id);
  if (!u) return null;
  const r = rectOf(f, u);
  const shown = u.el.closest('select') || u.el;
  if (!r.width || !r.height || (shown.checkVisibility && !shown.checkVisibility({ opacityProperty: true, visibilityProperty: true }))) return null;
  const c = { left: 0, top: 0, right: f.w, bottom: f.h };
  for (const el of clippersOf(f, u)) {
    const b = el.getBoundingClientRect();
    if (b.width < 3 || b.height < 3) return null;
    c.left = Math.max(c.left, b.left); c.top = Math.max(c.top, b.top);
    c.right = Math.min(c.right, b.right); c.bottom = Math.min(c.bottom, b.bottom);
  }
  const box = { left: Math.max(r.left, c.left), top: Math.max(r.top, c.top), right: Math.min(r.right, c.right), bottom: Math.min(r.bottom, c.bottom) };
  if (box.right - box.left > 2 && box.bottom - box.top > 2) return { box };
  const at = { x: (r.left + r.right) / 2, y: (r.top + r.bottom) / 2 };
  // When a whole panel is scrolled away its own clip is off screen too, so compare with the window first.
  const dir = r.bottom <= 2 ? 'up' : r.top >= f.h - 2 ? 'down' : r.right <= 2 ? 'left' : r.left >= f.w - 2 ? 'right'
    : r.bottom <= c.top + 2 ? 'up' : r.top >= c.bottom - 2 ? 'down' : r.right <= c.left + 2 ? 'left' : 'right';
  return { dir, at };
}

function unitAt(f, x, y) {
  const stack = [];
  const dig = (root) => {
    for (const el of root.elementsFromPoint(x, y)) {
      if (stack.includes(el)) continue;
      if (el.shadowRoot && el.shadowRoot !== root) dig(el.shadowRoot);
      stack.push(el);
    }
  };
  dig(f.doc);
  let best = null, bestDepth = Infinity;
  for (const [id, u] of f.units) {
    const depth = stack.indexOf(u.el.closest('select') || u.el);
    if (depth < 0 || depth >= bestDepth) continue;
    const r = rectOf(f, u);
    if (x >= r.left - 3 && x <= r.right + 3 && y >= r.top - 3 && y <= r.bottom + 3) { best = id; bestDepth = depth; }
  }
  return best;
}

function listen(f) {
  let down = null, queued = null;
  const on = (type, fn) => f.doc.addEventListener(type, fn, true);
  for (const type of ['click', 'auxclick', 'submit', 'dragstart', 'mousedown', 'dblclick']) on(type, (e) => e.preventDefault());
  on('pointerdown', (e) => { down = [e.clientX, e.clientY]; });
  on('pointerup', (e) => {
    if (!down || e.button !== 0 || Math.hypot(e.clientX - down[0], e.clientY - down[1]) > 6) return;
    down = null;
    clickLabel(unitAt(f, e.clientX, e.clientY));
  });
  on('pointermove', (e) => {
    const first = !queued;
    queued = [e.clientX, e.clientY];
    if (first) requestAnimationFrame(() => {
      if (f === frame) { hoverId = unitAt(f, ...queued); f.doc.documentElement.toggleAttribute('data-ic-hover', !!hoverId); }
      queued = null;
    });
  });
  f.doc.documentElement.addEventListener('pointerleave', () => { hoverId = null; });
  on('keydown', (e) => { if (e.key === 'Escape') { e.preventDefault(); closeEditor(); } });
}

function clickLabel(id) {
  if (!id) return closeEditor();
  if (mode === 'select') toggleMark(id);
  else openEditor(id);
}

/* ---------- drawing borders and arrows ---------- */

const boxes = new Map();
const arrows = {};
for (const dir of ['up', 'down', 'left', 'right']) {
  arrows[dir] = h('button', { class: `arrow ${dir}`, hidden: true, onclick: () => arrows[dir].target && goTo(arrows[dir].target) });
  ui.marks.append(arrows[dir]);
}

function drawBox(name, box, cls) {
  let el = boxes.get(name);
  if (!box) { if (el) { el.remove(); boxes.delete(name); } return; }
  if (!el) { el = h('div'); boxes.set(name, el); ui.marks.append(el); }
  const f = frame, s = f.scale, pad = 4;
  // Keep the border inside the stage so a label at the very edge still shows all four sides.
  const L = Math.max(0, f.left + box.left * s - pad), T = Math.max(0, box.top * s - pad);
  const R = Math.min(ui.stage.clientWidth, f.left + box.right * s + pad), B = Math.min(ui.stage.clientHeight, box.bottom * s + pad);
  const css = `left:${L.toFixed(1)}px;top:${T.toFixed(1)}px;width:${(R - L).toFixed(1)}px;height:${(B - T).toFixed(1)}px`;
  if (el.dataset.css !== css) { el.style.cssText = css; el.dataset.css = css; }
  if (el.className !== cls) el.className = cls;
}

function tick() {
  requestAnimationFrame(tick);
  if (!frame || frame.key !== curKey() || !frame.doc.defaultView) {
    for (const k of [...boxes.keys()]) drawBox(k);
    for (const a of Object.values(arrows)) a.hidden = true;
    return;
  }
  const live = new Set();
  const off = { up: [], down: [], left: [], right: [] };
  for (const { id, status } of labels) {
    const p = place(frame, id);
    if (p?.box) {
      live.add(id);
      const on = id === sel || (flash.id === id && performance.now() < flash.until);
      drawBox(id, p.box, `box ${status}${on ? ' on' : ''}`);
    } else if (p && status === 'todo') off[p.dir].push({ id, ...p.at });
  }
  const extra = hoverId && !live.has(hoverId) ? hoverId : null;
  const hov = extra && place(frame, extra);
  if (hov?.box) { live.add('hover'); drawBox('hover', hov.box, 'box hover'); }
  if (sel && !live.has(sel)) {
    const p = place(frame, sel);
    if (p?.box) { live.add(sel); drawBox(sel, p.box, 'box open on'); }
  }
  for (const k of [...boxes.keys()]) if (!live.has(k)) drawBox(k);

  const W = ui.stage.clientWidth, H = ui.stage.clientHeight;
  for (const [dir, list] of Object.entries(off)) {
    const a = arrows[dir];
    a.hidden = !list.length;
    if (!list.length) continue;
    const vertical = dir === 'up' || dir === 'down';
    const dist = { up: (p) => -p.y, down: (p) => p.y, left: (p) => -p.x, right: (p) => p.x }[dir];
    const near = list.reduce((m, p) => (dist(p) < dist(m) ? p : m));
    a.target = near.id;
    const text = `${{ up: '↑', down: '↓', left: '←', right: '→' }[dir]} ${list.length}`;
    if (a.textContent !== text) {
      a.textContent = text;
      a.setAttribute('aria-label', `${list.length} more to translate, ${{ up: 'above', down: 'below', left: 'to the left', right: 'to the right' }[dir]}`);
      a.title = a.getAttribute('aria-label');
    }
    if (vertical) a.style.left = Math.min(W - 48, Math.max(48, frame.left + near.x * frame.scale)) + 'px';
    else a.style.top = Math.min(H - 48, Math.max(48, near.y * frame.scale)) + 'px';
  }
  if (sel) placeEditor();
}

function goTo(id, { edit = false } = {}) {
  const u = frame?.units.get(id);
  if (!u) return;
  flash = { id, until: performance.now() + 1600 };
  if (!place(frame, id)?.box) {
    const calm = matchMedia('(prefers-reduced-motion: reduce)').matches;
    (u.el.closest('select') || u.el).scrollIntoView({ block: 'center', inline: 'center', behavior: calm ? 'instant' : 'smooth' });
  }
  if (edit) openEditor(id);
}

/* ---------- marking (studio only) ---------- */

function toggleMark(id) {
  if (!isStudio) return;
  const key = curKey(), unit = curSnap().units[id];
  const on = !isMarked(key, id);
  const set = (k, uid) => { (P.marks[k] ||= {})[uid] = on ? 1 : 0; };
  set(key, id);
  if (markEverywhere) {
    const missed = [];
    for (const [lang, snap] of Object.entries(pageOf(cur.page).snaps)) {
      if (lang === cur.lang) continue;
      const other = byPlace(snap, unit.k);
      if (other) set(keyOf(cur.page, lang), other); else missed.push(langName(lang));
    }
    if (missed.length) toast(`No matching label found in ${missed.join(', ')}. Check ${missed.length > 1 ? 'those languages' : 'that language'} by hand.`);
  }
  persist();
  renderChrome();
}

/* ---------- editor ---------- */

function setEdit(key, id, v, draft) {
  const group = (P.edits[key] ||= {});
  const old = group[id];
  if (v === null && (!old || old.v === null)) return;
  if (old && old.v === v && !!old.draft === !!draft) return;
  group[id] = { v, at: Math.max(Date.now(), (old?.at || 0) + 1), ...(draft ? { draft: 1 } : {}) };
  persist();
}

let area = null;
function openEditor(id) {
  if (sel === id) { area?.focus(); return; }
  closeEditor(true);
  const key = curKey(), snap = curSnap(), unit = snap.units[id], f = frame;
  const requested = isMarked(key, id);
  const e = editOf(key, id);
  sel = id;

  area = h('textarea', { rows: 3, dir: 'auto', lang: cur.lang, spellcheck: 'true', 'aria-label': `${langName(cur.lang)} text`, placeholder: requested ? `Type the ${langName(cur.lang)} translation` : '' });
  area.value = e ? e.v : requested ? '' : unit.t;
  const warn = h('p', { class: 'warn', hidden: true });
  const checkTags = () => {
    const bad = area.value.trim() ? brokenTags(unit.t, area.value) : [];
    const still = requested && triggerIn(area.value);
    warn.hidden = !bad.length && !still;
    warn.textContent = still ? `This stays red while it contains “${still}”.` : bad.length ? `Missing or unfinished: ${bad.map((n) => `<${n}>`).join(' ')}. Without these, the link or formatting is lost.` : '';
  };
  const update = () => {
    const v = area.value;
    setEdit(key, id, v.trim() && (requested || v !== unit.t) ? v : null, true);
    paint(f, id);
    checkTags();
    renderChrome();
  };
  const put = (v) => { area.value = v; update(); area.focus(); };
  const wrap = (n) => {
    const [a, b] = [area.selectionStart, area.selectionEnd];
    const atomic = unit.t.includes(`<${n}/>`);
    area.setRangeText(atomic ? `<${n}/>` : `<${n}>${area.value.slice(a, b)}</${n}>`, a, b, 'end');
    if (!atomic && a === b) area.selectionStart = area.selectionEnd = a + `<${n}>`.length;
    update();
    area.focus();
  };
  area.addEventListener('input', update);
  area.addEventListener('keydown', (ev) => {
    if (ev.isComposing || ev.keyCode === 229) return; // Enter is choosing a character (Japanese, Chinese…)
    if (ev.key === 'Enter' && !ev.shiftKey) { ev.preventDefault(); finish(); }
    if (ev.key === 'Escape') { ev.preventDefault(); closeEditor(); }
  });

  const others = Object.entries(pageOf(cur.page).snaps).filter(([l]) => l !== cur.lang).map(([l, s]) => {
    const oid = byPlace(s, unit.k);
    return oid && h('button', { class: 'other', type: 'button', title: `See this label on the ${langName(l)} page`, onclick: () => show(cur.page, l, { focus: oid }) },
      h('span', { class: 'lang' }, langName(l)), h('span', { dir: 'auto', lang: l }, plain(editOf(keyOf(cur.page, l), oid)?.v ?? s.units[oid].t)));
  }).filter(Boolean);
  const tags = tagNumbers(unit.t);

  ui.editor.replaceChildren(
    h('div', { class: 'row' },
      h('strong', {}, requested ? 'Translation needed' : 'Change this text'),
      h('button', { class: 'icon', type: 'button', 'aria-label': 'Close', onclick: () => closeEditor() }, '×')),
    h('div', { class: 'was' }, h('span', { class: 'lang' }, 'On the page now'), h('span', { dir: 'auto' }, unit.t)),
    others.length ? h('div', { class: 'others' }, others) : null,
    area,
    tags.length ? h('div', { class: 'tags' }, 'Keep these around the linked or formatted words:', tags.map((n) =>
      h('button', { type: 'button', class: 'tag', onmousedown: (ev) => ev.preventDefault(), onclick: () => wrap(n) }, unit.t.includes(`<${n}/>`) ? `<${n}/>` : `<${n}>…</${n}>`))) : null,
    warn,
    h('div', { class: 'row' },
      requested
        ? h('button', { type: 'button', class: 'btn small', onclick: () => put(unit.t) }, 'Use current text')
        : h('button', { type: 'button', class: 'btn small', onclick: () => put(unit.t) }, 'Restore original'),
      h('button', { type: 'button', class: 'btn primary small', onclick: () => finish() }, requested ? 'Done, next' : 'Done')),
    h('p', { class: 'hint' }, 'Enter to finish, Shift+Enter for a new line'));
  checkTags();
  renderChrome(); // the label we came from may just have been finished
  ui.editor.hidden = false;
  placeEditor();
  area.focus({ preventScroll: true });
  if (!requested) area.select();
}

function placeEditor() {
  const W = ui.stage.clientWidth, H = ui.stage.clientHeight, w = ui.editor.offsetWidth, eh = ui.editor.offsetHeight, gap = 14;
  const box = place(frame, sel)?.box;
  let x = W - w - 16, y = 16;
  if (box) {
    const s = frame.scale, L = frame.left + box.left * s, R = frame.left + box.right * s, T = box.top * s, B = box.bottom * s;
    x = L;
    if (B + gap + eh <= H) y = B + gap;
    else if (T - gap - eh >= 0) y = T - gap - eh;
    else { y = T; x = R + gap + w <= W ? R + gap : L - gap - w; }
  }
  x = Math.max(8, Math.min(W - w - 8, x));
  y = Math.max(8, Math.min(H - eh - 8, y));
  ui.editor.style.transform = `translate(${Math.round(x)}px,${Math.round(y)}px)`;
}

/* Closing always keeps what was typed. */
function closeEditor(quiet) {
  if (!sel) return;
  const id = sel, key = frame.key, e = editOf(key, id);
  sel = null;
  if (e?.draft) setEdit(key, id, e.v.trim() ? e.v : null, false);
  paint(frame, id);
  ui.editor.hidden = true;
  area = null;
  if (!quiet) renderChrome();
}

function finish() {
  const requested = isMarked(curKey(), sel);
  const from = sel;
  closeEditor();
  if (requested) next(from);
}

/* The next red label: rest of this page, then the same language on other pages. */
function next(from) {
  const list = labelsOf(cur.page, cur.lang);
  const at = from ? list.findIndex((l) => l.id === from) : -1;
  const here = [...list.slice(at + 1), ...list.slice(0, at + 1)].find((l) => l.status === 'todo');
  if (here) return goTo(here.id, { edit: mode === 'translate' });
  const start = P.pages.findIndex((p) => p.id === cur.page);
  for (let i = 1; i < P.pages.length; i++) {
    const p = P.pages[(start + i) % P.pages.length];
    const hit = p.snaps[cur.lang] && labelsOf(p.id, cur.lang).find((l) => l.status === 'todo');
    if (hit) return show(p.id, cur.lang, { focus: hit.id, edit: mode === 'translate' });
  }
  toast(`Every ${langName(cur.lang)} label is translated.${isStudio ? '' : ' Click Save to put your work into the file.'}`);
}

/* ---------- comments below the page ---------- */

let notesOpen = null; // null = open when there is something to read

/* Comments save as you type, like the rest of the page. There is always an empty one at the end. */
function renderNotes() {
  ui.notes.hidden = !cur.page;
  if (!cur.page) return;
  const key = curKey(), lang = langName(cur.lang);
  const list = commentsOf(key);
  const open = notesOpen ?? list.length > 0;
  const title = h('span', {});
  const recount = () => { const n = commentsOf(key).length; title.textContent = `Comments on this ${lang} page${n ? ` (${n})` : ''}`; };
  recount();

  const write = (id, v) => {
    const group = (P.comments[key] ||= {});
    const now = Math.max(Date.now(), (group[id]?.at || 0) + 1);
    group[id] = { v, at: now, made: group[id]?.made ?? now };
    persist();
    renderChrome();
    recount();
  };
  const row = (id, text) => {
    const box = h('textarea', { rows: 1, dir: 'auto', 'aria-label': id ? 'Comment' : 'New comment', placeholder: 'Add a comment, such as a translation for text in an image' });
    box.value = text;
    const del = h('button', { type: 'button', class: 'btn small', hidden: !id, onclick: () => {
      const was = box.value;
      write(id, null);
      const gone = h('li', {}, h('span', { class: 'grow note' }, 'Comment deleted'),
        h('button', { type: 'button', class: 'btn small', onclick: () => { write(id, was); const back = row(id, was); gone.replaceWith(back); back.firstChild.focus(); } }, 'Undo'));
      el.replaceWith(gone);
      gone.lastChild.focus();
    } }, 'Delete');
    const el = h('li', {}, box, del);
    box.addEventListener('input', () => {
      if (!id) {
        if (!box.value.trim()) return;
        id = 'c' + crypto.getRandomValues(new Uint32Array(2)).join('');
        box.setAttribute('aria-label', 'Comment');
        del.hidden = false;
        el.after(row(null, ''));
      }
      write(id, box.value.trim() ? box.value : null);
    });
    return el;
  };
  ui.notes.replaceChildren(
    h('button', { type: 'button', class: 'notes-head', 'data-k': 'notes', 'aria-expanded': String(open), onclick: () => { notesOpen = !open; renderNotes(); ui.notes.querySelector(open ? '.notes-head' : 'li:last-child textarea').focus(); } },
      title, h('span', { class: 'link' }, open ? 'Hide' : list.length ? 'Show' : 'Add')),
    ...(open ? [h('ul', {}, list.map(([id, c]) => row(id, c.v)), row(null, ''))] : []));
}
ui.notes.addEventListener('focusin', () => closeEditor());

/* ---------- sidebar and toolbar ---------- */

let labels = [];
const badge = (c) => (c.todo ? h('span', { class: 'badge todo', title: `${c.todo} to translate` }, c.todo)
  : c.done ? h('span', { class: 'badge done', title: 'All translated' }, '✓') : null);

const commentBadge = (n) => (n ? h('span', { class: 'badge talk', title: `${n} comment${n > 1 ? 's' : ''}` }, n) : null);

function renderChrome() {
  const focusKey = document.activeElement?.dataset?.k;
  const page = pageOf(cur.page);
  labels = page ? labelsOf(cur.page, cur.lang) : [];
  document.title = P.name + (isStudio ? ' – In Context' : '');

  const listScroll = ui.side.querySelector('.labels')?.scrollTop || 0;
  const sorted = ['todo', 'changed', 'done'].flatMap((s) => labels.filter((l) => l.status === s));
  ui.side.replaceChildren(...[
    h('div', { class: 'title' },
      h('h1', {}, P.name),
      isStudio && h('button', { class: 'link', 'data-k': 'rename', onclick: renameProject }, 'Rename')),
    isStudio && h('div', { class: 'stack' },
      h('button', { class: 'btn', 'data-k': 'add', onclick: () => pick.click() }, 'Add snapshots'),
      page && h('button', { class: 'btn primary', 'data-k': 'create', onclick: createFile }, 'Create translator file')),
    page && h('h2', {}, 'Pages'),
    page && h('nav', { class: 'pages', 'aria-label': 'Pages' }, P.pages.map((p) => {
      const lang = p.snaps[cur.lang] ? cur.lang : Object.keys(p.snaps)[0];
      return h('button', { class: 'item', 'data-k': 'p' + p.id, 'aria-current': p === page ? 'page' : null, onclick: () => show(p.id, lang) },
        h('span', { class: 'grow' }, p.name), commentBadge(Object.keys(p.snaps).reduce((n, l) => n + commentsOf(keyOf(p.id, l)).length, 0)), badge(countsOf(p.id, lang)));
    })),
    page && h('h2', {}, `${langName(cur.lang)} labels`),
    page && (sorted.length ? h('div', { class: 'labels' }, sorted.map(({ id, status }) => {
      const text = plain(editOf(curKey(), id)?.v ?? curSnap().units[id].t);
      const hidden = frame?.key === curKey() && !place(frame, id);
      return h('button', { class: 'item', 'data-k': 'l' + id, onclick: () => goTo(id, { edit: mode === 'translate' }) },
        h('span', { class: `dot ${status}`, title: { todo: 'Needs translation', done: 'Translated', changed: 'Changed' }[status] }, { todo: '', done: '✓', changed: '✎' }[status]),
        h('span', { class: 'grow clip', dir: 'auto' }, text, hidden && h('em', {}, 'Not visible in this snapshot')));
    })) : h('p', { class: 'note' }, mode === 'select' ? 'Click any text on the page to ask for a translation. Click again to undo.' : 'Nothing requested here. Click any text on the page to change it.')),
    (page || isStudio) && h('div', { class: 'foot' },
      page && h('div', { class: 'legend' },
        h('span', {}, h('i', { class: 'todo' }), 'Needs translation'), h('span', {}, h('i', { class: 'done' }), 'Translated'), h('span', {}, h('i', { class: 'changed' }), 'Existing text changed')),
      h('div', { class: 'links' },
        page && h('button', { class: 'link', 'data-k': 'csv', onclick: downloadCsv }, 'Download translations (CSV)'),
        isStudio && h('button', { class: 'link', 'data-k': 'settings', onclick: openSettings }, 'Settings'),
        isStudio && page && h('button', { class: 'link', 'data-k': 'new', onclick: newProject }, 'New project'))),
  ].filter(Boolean));
  const list = ui.side.querySelector('.labels');
  if (list) list.scrollTop = listScroll;

  const total = labels.filter((l) => l.status !== 'changed').length, done = labels.filter((l) => l.status === 'done').length;
  const unsaved = isStudio ? 0 : unsavedCount();
  ui.bar.hidden = !page;
  if (page) ui.bar.replaceChildren(...[
    h('div', { class: 'tabs', role: 'group', 'aria-label': 'Language' }, Object.keys(page.snaps).map((l) =>
      h('button', { class: 'tab', 'data-k': 't' + l, 'aria-pressed': String(l === cur.lang), onclick: () => show(page.id, l) }, langName(l), commentBadge(commentsOf(keyOf(page.id, l)).length), badge(countsOf(page.id, l))))),
    h('div', { class: 'grow' }),
    isStudio && h('div', { class: 'tabs', role: 'group', 'aria-label': 'Mode' }, [['select', 'Mark labels'], ['translate', 'Edit text']].map(([m, t]) =>
      h('button', { class: 'tab', 'data-k': 'm' + m, 'aria-pressed': String(m === mode), onclick: () => { closeEditor(true); mode = m; renderChrome(); } }, t))),
    isStudio && mode === 'select' && Object.keys(page.snaps).length > 1 && h('label', { class: 'check' },
      h('input', { type: 'checkbox', 'data-k': 'all', checked: markEverywhere, onchange: (e) => { markEverywhere = e.target.checked; } }), 'In all languages'),
    h('label', { class: 'check' }, 'Width', widthSelect()),
    isStudio && h('button', { class: 'btn', 'data-k': 'edit', onclick: editPage }, 'Page settings'),
    mode === 'translate' && total > 0 && h('span', { class: 'progress' }, `${done} of ${total} translated`),
    mode === 'translate' && total > done && h('button', { class: 'btn', 'data-k': 'next', onclick: () => { const id = sel; closeEditor(); next(id); } }, 'Next'),
    !isStudio && h('button', { class: 'btn primary', 'data-k': 'save', onclick: save }, unsaved ? `Save (${unsaved})` : 'Save'),
  ].filter(Boolean));

  ui.empty.hidden = !!page;
  if (!page && !ui.empty.firstChild) ui.empty.append(
    h('h2', {}, 'Add the pages you want translated'),
    h('p', {}, 'Drop snapshot files here, one for each page and language.'),
    h('button', { class: 'btn primary', onclick: () => pick.click() }, 'Choose files'),
    h('dl', {},
      h('dt', {}, 'With the extension'), h('dd', {}, 'Open a page, click the In Context icon, and give it a name and a language. It appears here.'),
      h('dt', {}, 'Without it'), h('dd', {}, 'In Chrome or Edge, press Ctrl+S (⌘S on a Mac) and choose “Webpage, Single File”.'),
      h('dt', {}, 'Back from a translator'), h('dd', {}, 'Drop their file here to merge the translations into your project.')));
  if (focusKey && document.activeElement === document.body) document.querySelector(`[data-k="${CSS.escape(focusKey)}"]`)?.focus({ preventScroll: true });
}

function widthSelect() {
  const own = curSnap().w || 1440;
  const opts = [[0, `${own} px (original)`], ...[1440, 1024, 768, 390].filter((w) => w !== own).map((w) => [w, `${w} px`])];
  return h('select', { 'data-k': 'w', onchange: (e) => { widthOverride = +e.target.value; for (const f of frames.values()) { for (const u of f.units.values()) u.clips = null; layoutFrame(f); } } },
    opts.map(([v, t]) => h('option', { value: String(v), selected: v === widthOverride }, t)));
}

/* ---------- saving ---------- */

async function ownSources() {
  const js = document.getElementById('ic-js');
  if (js) return { js: js.textContent, css: document.getElementById('ic-css').textContent };
  const [j, c] = await Promise.all(['app.js', 'app.css'].map((u) => fetch(u).then((r) => r.text())));
  return { js: j, css: c };
}
async function buildFile(savedAt) {
  const { js, css } = await ownSources();
  return assemble({ title: P.name, css, js, data: { ...P, triggers, assets: usedAssets(P.pages, P.assets), savedAt } });
}

function download(name, content, type) {
  const url = URL.createObjectURL(new Blob([content], { type }));
  h('a', { href: url, download: name }).click();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}

const fileSlug = () => (P.name.replace(/[\\/:*?"<>|]+/g, ' ').trim() || 'translations') + '.html';
const ownFileName = () => {
  let last = '';
  try { last = decodeURIComponent(location.pathname.split('/').pop()); } catch { /* fall through */ }
  return /\.html?$/i.test(last) ? last : fileSlug();
};

/* → 'saved', 'downloaded' or 'cancelled' */
let sessionHandle = null;
async function writeFile(name, build, rememberAs) {
  let handle = null;
  if (window.showSaveFilePicker) {
    try {
      if (rememberAs) {
        handle = sessionHandle;
        if (!handle) { const h0 = await kvGet(rememberAs).catch(() => null); if (h0?.name === name) handle = h0; }
        if (handle && (await handle.requestPermission({ mode: 'readwrite' })) !== 'granted') handle = null;
      }
      handle ||= await showSaveFilePicker({ id: 'in-context', suggestedName: name, types: [{ description: 'Web page', accept: { 'text/html': ['.html'] } }] });
    } catch (e) {
      if (e.name === 'AbortError') return 'cancelled';
      handle = null; // not allowed here, so download instead
    }
  }
  const html = await build();
  if (handle) {
    try {
      const w = await handle.createWritable();
      await w.write(html);
      await w.close();
      if (rememberAs) { sessionHandle = handle; kvSet(rememberAs, handle).catch(() => {}); }
      return 'saved';
    } catch { sessionHandle = null; /* moved, deleted or locked */ }
  }
  download(name, html, 'text/html');
  return 'downloaded';
}

let saving = false;
async function save() {
  if (saving) return;
  saving = true;
  try {
    closeEditor();
    const name = ownFileName();
    const at = Date.now();
    const how = await writeFile(name, () => buildFile(at), `file:${P.id}:${location.pathname}`);
    if (how === 'cancelled') return;
    P.savedAt = at;
    persist();
    renderChrome();
    toast(how === 'saved' ? 'Saved. The file now contains all your translations.'
      : `Downloaded ${name}. This browser can’t overwrite the original, so replace it with the downloaded copy.`, 9000);
  } catch (e) {
    toast(`Saving failed: ${e.message}. Your progress is still kept in this browser.`, 12000);
  } finally { saving = false; }
}

async function createFile() {
  closeEditor();
  const asked = everySnap().reduce((n, s) => { const c = countsOf(s.pid, s.lang); return n + c.todo + c.done; }, 0);
  if (!asked && !(await dialog('No labels are marked', h('p', {}, 'Translators could still change any text, but nothing will be highlighted for them.'), 'Create anyway'))) return;
  if (P.name === UNTITLED) {
    const name = await askText('Name this project', '', 'Continue');
    if (!name) return;
    P.name = name;
    persist();
    renderChrome();
  }
  const how = await writeFile(fileSlug(), () => buildFile(Date.now()));
  if (how !== 'cancelled') toast(`${how === 'saved' ? 'Created' : 'Downloaded'} the translator file with ${asked} label${asked === 1 ? '' : 's'} marked. It opens in any browser.`, 8000);
}

function downloadCsv() {
  closeEditor();
  const rows = [['Page', 'Language', 'Status', 'Original text', 'Translation or comment', 'URL']];
  for (const { pid, lang } of everySnap()) {
    const s = snapAt(pid, lang);
    for (const { id, status } of labelsOf(pid, lang)) rows.push([pageOf(pid).name, lang, { todo: 'Missing', done: 'Translated', changed: 'Changed' }[status], s.units[id].t, status === 'todo' ? '' : editOf(keyOf(pid, lang), id).v, s.url]);
    for (const [, c] of commentsOf(keyOf(pid, lang))) rows.push([pageOf(pid).name, lang, 'Comment', '', c.v, s.url]);
  }
  download(P.name + '.csv', '\ufeff' + rows.map((r) => r.map((c) => `"${String(c).replace(/"/g, '""')}"`).join(',')).join('\r\n'), 'text/csv');
}

/* ---------- studio: adding and managing snapshots ---------- */

const pick = h('input', { type: 'file', multiple: true, accept: '.mhtml,.mht,.html,.htm', onchange: () => { addFiles([...pick.files]); pick.value = ''; } });

function putSnapshot(name, lang, imported, meta) {
  let page = P.pages.find((p) => p.name.toLowerCase() === name.toLowerCase());
  if (!page) P.pages.push((page = { id: 'g' + hash(P.id + name + Date.now() + Math.random()), name, snaps: {} }));
  const key = keyOf(page.id, lang);
  const { html, units, url } = imported, snap = { html, units, url };
  const gone = Object.keys(P.marks[key] || {}).filter((id) => !snap.units[id]);
  const lost = gone.filter((id) => P.marks[key][id]);
  for (const id of gone) delete P.marks[key][id];
  page.snaps[lang] = { ...snap, ...meta };
  Object.assign(P.assets, imported.assets);
  frames.get(key)?.el.remove();
  if (frame?.key === key) frame = null;
  frames.delete(key);
  expander = null;
  return { page, lost: lost.length };
}

function guessFromName(file) {
  const stem = file.replace(/\.(mhtml|mht|html?)$/i, '');
  const m = /^(.+?)[ ._-]+\(?([a-z]{2}(?:[-_][a-z]{2,4})?)\)?$/i.exec(stem);
  const known = m && COMMON_LANGS.includes(normalizeLang(m[2]));
  return known ? { name: m[1], lang: normalizeLang(m[2]) } : { name: stem, lang: '' };
}

function packageIn(text) {
  if (!text.includes('id="ic-data"')) return null;
  try {
    const data = JSON.parse(new DOMParser().parseFromString(text, 'text/html').getElementById('ic-data').textContent);
    return data?.pages && data.edits ? data : null;
  } catch { return null; }
}

async function addFiles(files) {
  const rows = [], problems = [];
  toast('Reading files…', 60000);
  for (const file of files) {
    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      const pkg = /\.html?$/i.test(file.name) && packageIn(new TextDecoder().decode(bytes));
      if (pkg) { await openPackage(pkg, file.name); continue; }
      const imported = importSnapshot(bytes);
      const guess = guessFromName(file.name);
      rows.push({ file: file.name, imported, name: h('input', { type: 'text', value: guess.name, list: 'ic-pages', 'aria-label': 'Page name' }),
        lang: h('input', { type: 'text', value: guess.lang || normalizeLang(imported.lang), list: 'ic-langs', placeholder: 'e.g. fr', 'aria-label': 'Language' }),
        width: h('input', { type: 'number', value: '1440', min: '320', max: '3840', 'aria-label': 'Screen width in pixels' }) });
    } catch (e) { problems.push(`${file.name}: ${e.message}`); }
  }
  if (!rows.length && !problems.length) return;
  ui.toast.classList.remove('on');
  if (!rows.length) return void toast(problems.join(' '), 12000);
  const err = h('p', { class: 'warn', hidden: true });
  const fail = (msg) => { err.textContent = msg; err.hidden = false; return false; };
  const ok = await dialog(`Add ${rows.length} snapshot${rows.length > 1 ? 's' : ''}`, h('div', {},
    h('p', {}, 'Give the same page the same name in every language.'),
    h('table', {}, h('thead', {}, h('tr', {}, ['File', 'Page name', 'Language', 'Width'].map((t) => h('th', {}, t)))),
      h('tbody', {}, rows.map((r) => h('tr', {}, h('td', { class: 'file' }, r.file, r.imported.missing > 0 && h('em', {}, `${r.imported.missing} images or styles missing`), r.imported.noFonts && h('em', {}, 'Web fonts not included')), h('td', {}, r.name), h('td', {}, r.lang), h('td', {}, r.width))))),
    h('datalist', { id: 'ic-pages' }, P.pages.map((p) => h('option', { value: p.name }))),
    h('datalist', { id: 'ic-langs' }, COMMON_LANGS.map((c) => h('option', { value: c }, langName(c)))),
    rows.some((r) => r.imported.noFonts) ? h('p', {}, 'Files saved from the browser menu leave out web fonts, so text may be a slightly different width than on the real page. Snapshots taken with the extension keep them.') : null,
    problems.length ? h('p', { class: 'warn' }, 'Skipped: ' + problems.join(' ')) : null, err), 'Add', () => {
    const seen = new Set();
    for (const r of rows) {
      if (!r.name.value.trim() || !r.lang.value.trim()) return fail('Every snapshot needs a name and a language.');
      const k = r.name.value.trim().toLowerCase() + '|' + normalizeLang(r.lang.value);
      if (seen.has(k)) return fail(`Two files are both “${r.name.value.trim()}” in ${langName(normalizeLang(r.lang.value))}.`);
      seen.add(k);
    }
    return true;
  });
  if (!ok) return;
  let first, lost = 0;
  for (const r of rows) {
    const lang = normalizeLang(r.lang.value);
    const res = putSnapshot(r.name.value.trim(), lang, r.imported, { w: +r.width.value || 1440 });
    lost += res.lost;
    first ||= [res.page.id, lang];
  }
  await afterAdding(first, lost);
}

async function afterAdding(first, lost) {
  await persistPages();
  await show(...first);
  if (lost) toast(`${lost} marked label${lost > 1 ? 's' : ''} no longer match${lost > 1 ? '' : 'es'} the new snapshot and ${lost > 1 ? 'were' : 'was'} unmarked.`, 9000);
}

/* A translator file: merge its work, or open it as the project. */
async function openPackage(pkg, name) {
  if (pkg.id === P.id) {
    const work = () => JSON.stringify([P.edits, P.comments]);
    const before = work();
    mergeWork(pkg);
    toast(before === work() ? `${name} has nothing newer than this project.` : `Merged the translations and comments from ${name}.`);
  } else {
    if (P.pages.length && !(await dialog(`Open “${pkg.name}”?`, h('p', {}, `It belongs to a different project and will replace “${P.name}” here. Create a translator file from the current project first if you want to keep it.`), 'Replace'))) return;
    // Keep the borders it was made with, even if this tool's settings differ.
    const { triggers: theirs = [], ...project } = pkg;
    for (const p of project.pages) for (const [lang, s] of Object.entries(p.snaps)) for (const [id, u] of Object.entries(s.units)) {
      if (theirs.some((t) => plain(u.t).includes(t))) ((project.marks ||= {})[keyOf(p.id, lang)] ||= {})[id] ??= 1;
    }
    P = { ...blankProject(), ...project };
    toast(`Opened “${pkg.name}”.`);
  }
  dropFrames();
  await persistPages();
  mode = 'translate';
  await show(cur.page, cur.lang);
}

let draining = null;
/* Captures sent by the extension popup. */
function drainInbox() {
  return (draining ||= navigator.locks.request('ic-inbox', async () => {
    const keys = await dbRun('inbox', 'readonly', (s) => s.getAllKeys());
    let first, lost = 0;
    for (const key of keys) {
      const item = await dbRun('inbox', 'readonly', (s) => s.get(key));
      try {
        const res = putSnapshot(item.name, item.lang, importSnapshot(new Uint8Array(await item.blob.arrayBuffer())), { w: item.w });
        lost += res.lost;
        first = [res.page.id, item.lang];
      } catch (e) { toast(`Could not add “${item.name}”: ${e.message}`, 12000); }
      await dbRun('inbox', 'readwrite', (s) => s.delete(key));
    }
    if (first) await afterAdding(first, lost);
  }).finally(() => { draining = null; }));
}

async function renameProject() {
  const name = await askText('Project name', P.name, 'Rename');
  if (name) { P.name = name; persist(); renderChrome(); }
}
async function useSettings() {
  triggers = await loadTriggers();
  placeholderCache = new WeakMap();
}
async function openSettings() {
  closeEditor();
  const fields = settingsFields(triggers);
  if (!(await dialog('Settings', fields.el, 'Save'))) return;
  try { await saveTriggers(fields.read()); await useSettings(); } catch (e) { storeFailed(e); }
  renderChrome();
}
async function newProject() {
  if (!(await dialog('Start a new project?', h('p', {}, `“${P.name}” will be cleared from this tool. A translator file you created earlier can be opened here again at any time.`), 'Clear and start'))) return;
  closeEditor(true);
  P = blankProject();
  await persistPages();
  show();
}
async function editPage() {
  closeEditor();
  const page = pageOf(cur.page), lang = cur.lang;
  const name = h('input', { type: 'text', value: page.name, required: true });
  const width = h('input', { type: 'number', value: String(curSnap().w || 1440), min: '320', max: '3840' });
  const remove = h('input', { type: 'checkbox' });
  const err = h('p', { class: 'warn', hidden: true });
  if (!(await dialog('Page settings', h('div', { class: 'fields' },
    h('label', {}, 'Page name', name), h('label', {}, `Screen width of the ${langName(lang)} snapshot`, width),
    h('label', { class: 'check' }, remove, `Remove the ${langName(lang)} snapshot, with its translations and comments`), err), 'Apply', () => {
    const clash = P.pages.some((p) => p !== page && p.name.toLowerCase() === name.value.trim().toLowerCase());
    if (clash) { err.textContent = 'Another page already has this name.'; err.hidden = false; }
    return !clash;
  }))) return;
  page.name = name.value.trim() || page.name;
  page.snaps[lang].w = +width.value || 1440;
  if (remove.checked) {
    delete page.snaps[lang];
    delete P.marks[keyOf(page.id, lang)];
    delete P.edits[keyOf(page.id, lang)];
    delete P.comments[keyOf(page.id, lang)];
    if (!Object.keys(page.snaps).length) P.pages = P.pages.filter((p) => p !== page);
    dropFrames();
  }
  await persistPages();
  show(cur.page, cur.lang);
}

/* ---------- start ---------- */

new ResizeObserver(() => { for (const f of frames.values()) layoutFrame(f); }).observe(ui.stage);

async function start() {
  if (isStudio) {
    for (const type of ['dragover', 'drop']) addEventListener(type, (e) => {
      e.preventDefault();
      if (type === 'drop' && e.dataTransfer.files.length) addFiles([...e.dataTransfer.files]);
    });
    try {
      const [light, heavy] = await Promise.all([kvGet('light'), kvGet('heavy')]);
      if (light && heavy && light.id === heavy.id) {
        const { cur: last, ...rest } = light;
        P = { ...blankProject(), ...rest, pages: heavy.pages, assets: heavy.assets };
        cur = last;
      }
      await useSettings();
      new BroadcastChannel('in-context').onmessage = async (e) => {
        if (e.data !== 'settings') return drainInbox();
        await useSettings();
        renderChrome();
      };
      addEventListener('pagehide', persistNow);
      await show(cur.page, cur.lang);
      await drainInbox();
    } catch (e) { renderChrome(); storeFailed(e); }
  } else {
    const local = readLocal();
    mergeWork(local);
    if (local?.cur) cur = local.cur;
    await show(cur.page, cur.lang);
  }
}
renderChrome();
requestAnimationFrame(tick);
start();
