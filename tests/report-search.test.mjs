// Searching reports by segment, month, product and frequency (Sampadha-v2/report-search.js).
import test from 'node:test';
import assert from 'node:assert/strict';
import { load } from './load.mjs';

const site = load('report-search.js');
const fn = (n) => site.get(n);
const r = (o) => ({ rows: [], ...o });
const REPORTS = [
  r({ ref: 'CASH-1', segment: 'Cash', cashProduct: 'LC', frequency: 'Monthly', createdAt: '2026-11-03T06:00:00Z', sentAt: '2026-11-03T08:00:00Z' }),
  r({ ref: 'CASH-2', segment: 'Cash', cashProduct: 'TT', frequency: 'Quarterly', createdAt: '2026-11-30T20:00:00Z' }),
  r({ ref: 'RPT-1', segment: 'Multi', rows: [{ product: 'Bronze' }, { product: 'Gold' }, { product: 'Gold' }], createdAt: '2026-10-31T10:00:00Z', sentAt: '2026-11-01T04:00:00Z' }),
];
const refs = (filters) => fn('reportSearchApply')(REPORTS, filters).map((x) => x.ref).join(',');

test('the month is when the report was sent, else made, in India time', () => {
  assert.equal(fn('reportSearchMonth')(REPORTS[0]), '2026-11');
  assert.equal(fn('reportSearchMonth')(REPORTS[1]), '2026-12'); // 30 Nov 20:00 UTC is 1 Dec in India
  assert.equal(fn('reportSearchMonth')(REPORTS[2]), '2026-11'); // made in Oct, sent in Nov
  assert.equal(fn('reportSearchMonthLabel')('2026-12'), 'Dec 2026');
});

test('a Multi report is found by any of its legs tiers', () => {
  assert.deepEqual(JSON.parse(JSON.stringify(fn('reportSearchProducts')(REPORTS[2]))), ['Bronze', 'Gold']);
  assert.equal(refs({ product: 'Gold' }), 'RPT-1');
});

test('filters combine, and empty ones match everything', () => {
  assert.equal(refs({}), 'CASH-1,CASH-2,RPT-1');
  assert.equal(refs({ month: '2026-11' }), 'CASH-1,RPT-1');
  assert.equal(refs({ segment: 'Cash', month: '2026-11' }), 'CASH-1');
  assert.equal(refs({ product: 'TT', frequency: 'Quarterly' }), 'CASH-2');
  assert.equal(refs({ frequency: 'Monthly' }), 'CASH-1'); // frequency is Cash only
  assert.equal(refs({ segment: 'Multi', frequency: 'Monthly' }), '');
});
