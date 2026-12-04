// Profile page: the PAN is shown masked until the person asks for it.
//
// role-app.js draws the sign-in screen as it loads, so it cannot run in the test sandbox
// (tests/load.mjs). panCell is a pure function, so it is taken from the file by itself.
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const source = readFileSync(resolve(import.meta.dirname, '..', 'Sampadha-v2', 'role-app.js'), 'utf8'),
  from = source.indexOf('const panCell ='),
  to = source.indexOf("document.addEventListener('click'", from);
assert.ok(from > 0 && to > from, 'panCell was not found in role-app.js');
const esc = (v) =>
  String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const panCell = vm.runInNewContext(source.slice(from, to) + '; panCell', { esc });

test('a PAN is shown masked, with the full value kept for the Show button', () => {
  const html = panCell('ABCDE1234F');
  assert.match(html, />ABCDE••••F<\/span>/);
  assert.match(html, /data-pan="ABCDE1234F"/);
  assert.match(html, /data-pan-toggle aria-pressed="false">Show</);
});

test('a missing PAN is shown as it is, with no button', () => {
  assert.equal(panCell('—'), '—');
  assert.equal(panCell(''), '');
});

test('a PAN that is not ten letters and digits is escaped, not trusted', () => {
  assert.equal(panCell('<b>x</b>'), '&lt;b&gt;x&lt;/b&gt;');
});
