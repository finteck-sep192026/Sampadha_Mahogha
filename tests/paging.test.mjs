// Reading a table page by page: the server caps a request at 1000 rows without saying so, so a
// list must never be assumed complete after one request.
import test from 'node:test';
import assert from 'node:assert/strict';
import { load } from './load.mjs';

const readAllPages = load('api.js').run('window.Api.readAllPages');
// A table of `total` rows that serves at most `cap` rows per request, and counts the requests.
const table = (total, cap = 1000) => {
  const calls = [];
  return {
    calls,
    fetch: async (from, to) => {
      calls.push([from, to]);
      const rows = [];
      for (let i = from; i <= Math.min(to, from + cap - 1, total - 1); i++) rows.push(i);
      return rows;
    },
  };
};

test('a table under one page is read in one request', async () => {
  const t = table(17);
  assert.equal((await readAllPages(t.fetch)).length, 17);
  assert.deepEqual(t.calls, [[0, 999]]);
});

test('a table over 1000 rows is read whole, in order, with no gap or repeat', async () => {
  const t = table(2500),
    rows = Array.from(await readAllPages(t.fetch));
  assert.equal(rows.length, 2500);
  assert.deepEqual(rows, Array.from({ length: 2500 }, (_, i) => i));
  assert.deepEqual(t.calls, [[0, 999], [1000, 1999], [2000, 2999]]);
});

test('a table of exactly one page asks once more and stops on the empty page', async () => {
  const t = table(1000);
  assert.equal((await readAllPages(t.fetch)).length, 1000);
  assert.equal(t.calls.length, 2);
});

test('a limit stops the reading and never asks for more than it needs', async () => {
  const t = table(5000);
  assert.equal((await readAllPages(t.fetch, 501)).length, 501);
  assert.deepEqual(t.calls, [[0, 500]]);
  const big = table(5000);
  assert.equal((await readAllPages(big.fetch, 1501)).length, 1501);
  assert.deepEqual(big.calls, [[0, 999], [1000, 1500]]);
});

test('an empty table gives an empty list', async () => {
  assert.equal((await readAllPages(table(0).fetch)).length, 0);
  assert.equal((await readAllPages(async () => null)).length, 0);
});
