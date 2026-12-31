// A small shop in three languages, using the page features that usually break snapshots.
import http from 'node:http';
import { execSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
const font = readFileSync(execSync('fc-match -f %{file} sans-serif').toString());
const T = {
  en: { title: 'Basket', nav: ['Bikes', 'Repairs', 'Our workshop'], h: 'Your basket', lead: 'Free delivery on orders over £50. Read our <a href="/terms">delivery terms</a> before you <b>pay</b>.', item: 'Touring bike, 54 cm frame', add: 'Add a gift note', ph: 'Write your message', sel: ['Standard delivery', 'Next-day delivery'], pay: 'Continue to payment', side: 'Order summary', total: 'Total', promo: 'Have a promo code?', like: 'You may also like', cards: ['Rear light', 'Bell', 'Pannier bag', 'Lock', 'Helmet', 'Water bottle'], shadow: 'Rated excellent by 2,140 riders', foot: 'Returns are free for 30 days', ret: 'Start a return', dis: 'Out of stock', menu: 'Sign out' },
};
T.fr = { ...T.en, title: 'Panier', nav: ['Vélos', 'Réparations', 'Notre atelier'], h: 'Votre panier', item: 'Vélo de randonnée, cadre 54 cm', side: 'Récapitulatif', total: 'Total', pay: 'Passer au paiement', like: 'Vous aimerez aussi', cards: ['Feu arrière', 'Sonnette', 'Sacoche', 'Antivol', 'Helmet', 'Gourde'] };
T.de = { ...T.en, title: 'Warenkorb', nav: ['Räder', 'Reparaturen', 'Unsere Werkstatt'], h: 'Ihr Warenkorb', item: 'Reiserad, Rahmen 54 cm', side: 'Übersicht', total: 'Summe', pay: 'Weiter zur Zahlung', like: 'Das könnte Ihnen gefallen', foot: 'STRING_PLACEHOLDER (returns)' };
const css = `@font-face{font-family:X;src:url(/x.woff2)}*{box-sizing:border-box}body{margin:0;font:16px/1.5 X,Georgia,serif;color:#22312b;background:#f7f4ec}
header{position:sticky;top:0;background:#1f4d3d;color:#fff;display:flex;gap:28px;padding:18px 48px;align-items:center;z-index:2}header a{color:#fff;text-decoration:none}header img{width:32px;height:32px}
main{display:grid;grid-template-columns:1fr 320px;gap:40px;max-width:1100px;margin:auto;padding:48px}h1{font-size:44px;margin:0}
.card{background:#fff url(/bg.png) repeat-y;padding:20px;border-radius:8px;margin:20px 0;position:relative}.card a.cover{position:absolute;inset:0}
.pay{background:#c8553d;color:#fff;border:0;padding:14px 26px;font:inherit;border-radius:6px}.row{display:flex;gap:16px;overflow-x:auto;width:600px}.row div{flex:0 0 220px;height:110px;background:#fff;padding:16px;border-radius:8px}
.scroll{height:120px;overflow:auto;background:#fff;padding:12px}.gap{height:500px}footer{background:#1f4d3d;color:#fff;padding:40px 48px}.menu{display:none}input,select{padding:10px;font:inherit}
@media(max-width:700px){main{grid-template-columns:1fr;padding:20px}.row{width:auto}}`;
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
const logo = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><circle cx="16" cy="16" r="14" fill="none" stroke="#f2b544" stroke-width="4"/></svg>`;
const page = (l, t) => `<!doctype html><html lang="${l}"><head><title>${t.title} – Spoke &amp; Co</title><link rel="stylesheet" href="/s.css"><style id="dyn"></style></head><body>
<header><img src="/logo.svg" alt=""><strong>Spoke &amp; Co</strong>${t.nav.map((n) => `<a href="/x"><span>${n}</span></a>`).join(' ')}<div class="menu">${t.menu}</div></header>
<main><div>${l === 'de' ? '<div class="banner"></div>' : ''}<h1>${t.h}</h1><p id="lead">${t.lead}</p>
<div class="card"><h3>${t.item}</h3><p>${t.add}</p><a class="cover" href="/x"></a></div>
<p><input id="msg" placeholder="${t.ph}"> <input id="typed" value=""><input id="pw" type="password" value="hunter2" hidden> <select id="s">${t.sel.map((s) => `<option>${s}</option>`).join('')}</select></p>
<button class="pay" onclick="location='/x'">${t.pay}</button> <button disabled id="dis">${t.dis}</button>
<h2>${t.like}</h2><div class="row">${t.cards.map((c) => `<div>${c}</div>`).join('')}</div>
<x-rating></x-rating><div class="gap"></div><svg id="ic" width="24" height="24"><use href="/sprite.svg#star"></use></svg></div>
<aside><h2>${t.side}</h2><p>${t.total}: <span>£1,240</span></p><div class="scroll"><p>${t.side}</p><div style="height:200px"></div><p>${t.promo}</p></div></aside></main>
<footer><p>${t.foot}</p><a href="/x" style="color:#fff">${t.ret}</a></footer>
<script>typed.value='typed by user';s.selectedIndex=1;dyn.sheet.insertRule('h1{color:rgb(200, 85, 61)}');
customElements.define('x-rating',class extends HTMLElement{constructor(){super();const r=this.attachShadow({mode:'open'});r.innerHTML='<p>${t.shadow}</p>';const c=new CSSStyleSheet();c.replaceSync('p{color:rgb(1, 2, 3)}');r.adoptedStyleSheets=[c]}});</script></body></html>`;
export const serve = (port) => new Promise((ok) => {
  const s = http.createServer((q, r) => {
    const send = (type, body) => { r.setHeader('content-type', type); r.end(body); };
    if (q.url === '/s.css') return send('text/css', css);
    if (q.url.endsWith('.png')) return send('image/png', png);
    if (q.url === '/x.woff2') return send('font/woff2', font);
    if (q.url === '/logo.svg') return send('image/svg+xml', logo);
    if (q.url === '/sprite.svg') return send('image/svg+xml', '<svg xmlns="http://www.w3.org/2000/svg"><symbol id="star" viewBox="0 0 10 10"><rect width="10" height="10" fill="#f2b544"/></symbol></svg>');
    const l = q.url.split('/')[1];
    // Strict sites block page scripts from fetching; the extension must still get fonts and icons.
    if (T[l]) r.setHeader('content-security-policy', "connect-src 'none'");
    if (T[l]) return send('text/html; charset=utf-8', page(l, T[l]));
    r.statusCode = 404; r.end();
  }).listen(port, () => ok(s));
});
