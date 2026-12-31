// Builds dist/: the unpacked extension and the standalone tool. No dependencies.
import { readFileSync as read, writeFileSync as write, mkdirSync, rmSync, cpSync } from 'node:fs';
import vm from 'node:vm';

const src = (f) => read(new URL(`src/${f}`, import.meta.url), 'utf8');
const out = new URL('dist/', import.meta.url);
const wrap = (...files) => `(() => {\n'use strict';\n${files.map(src).join('\n')}\n})();\n`;

const js = wrap('core.js', 'store.js', 'dom.js', 'settings.js', 'app.js');
const css = src('app.css');
if (/<\/script|<!--/i.test(js) || /<\/style/i.test(css)) throw new Error('Source would break out of its inline tag');

const assemble = vm.runInNewContext(`${src('core.js')}\nassemble`, { Intl });
rmSync(out, { recursive: true, force: true });
mkdirSync(out);
write(new URL('in-context.html', out), assemble({ title: 'In Context', css, js, data: null }));

const ext = new URL('in-context-extension/', out);
cpSync(new URL('extension/', import.meta.url), ext, { recursive: true });
write(new URL('app.js', ext), js);
write(new URL('app.css', ext), css);
write(new URL('popup.js', ext), wrap('core.js', 'store.js', 'popup.js'));
write(new URL('settings.js', ext), wrap('store.js', 'dom.js', 'settings.js', 'settings-page.js'));
console.log('Built dist/in-context.html and dist/in-context-extension/');
