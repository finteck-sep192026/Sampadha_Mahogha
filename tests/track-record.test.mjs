// Track record: profit per call and hit rate, from entry prices and recorded exits.
import test from 'node:test';
import assert from 'node:assert/strict';
import { load } from './load.mjs';

const site = load('track-record.js');
const plain = (value) => JSON.parse(JSON.stringify(value));
const callsOf = (reports) => plain(site.get('trackRecordCalls')(reports));
const summary = (reports) => plain(site.get('trackRecordSummary')(site.get('trackRecordCalls')(reports)));

const leg = (changes = {}) => ({
  adviceName: 'CALL BUY NIFTY 1',
  strategyName: 'CALL BUY',
  product: 'Bronze',
  symbol: 'NIFTY',
  side: 'BUY',
  lots: 3,
  lotSize: 65,
  entryPriceStart: 120,
  entryPriceEnd: 120,
  remainingLots: 3,
  status: 'Open',
  exits: [],
  ...changes,
});
const exit = (price, lots, lotSize = 65) => ({ price, lots, quantity: lots * lotSize, recordedAt: Date.parse('2026-12-02T05:00:00Z') });
const report = (rows, changes = {}) => ({
  id: 'r1',
  ref: 'RPT-1',
  segment: 'Multi',
  title: 'Test',
  voided: false,
  recipients: ['c1'],
  sentAt: '2026-12-01T05:00:00Z',
  rows,
  ...changes,
});

test('a BUY closed above its entry is a hit', () => {
  const [call] = callsOf([report([leg({ remainingLots: 0, status: 'Closed', exits: [exit(150, 3)] })])]);
  assert.equal(call.state, 'Closed');
  assert.equal(call.realised, (150 - 120) * 3 * 65);
});

test('a SELL profits when the price falls', () => {
  const [call] = callsOf([report([leg({ side: 'SELL', remainingLots: 0, status: 'Closed', exits: [exit(90, 3)] })])]);
  assert.equal(call.realised, (120 - 90) * 3 * 65);
});

test('an entry range is taken at its midpoint', () => {
  const [call] = callsOf([report([leg({ entryPriceEnd: 125, exits: [exit(125, 1)], remainingLots: 2, status: 'Partially Closed' })])]);
  assert.equal(call.state, 'Partly closed');
  assert.equal(call.realised, 2.5 * 65);
});

test('several exits on one leg add up', () => {
  const [call] = callsOf([report([leg({ remainingLots: 0, status: 'Closed', exits: [exit(140, 1), exit(100, 2)] })])]);
  assert.equal(call.realised, (20 * 1 - 20 * 2) * 65);
});

test('legs of one strategy are one call; a spread nets its legs', () => {
  const rows = [
    leg({ adviceName: 'BULL PUT X', side: 'SELL', entryPriceStart: 100, entryPriceEnd: 100, lots: 1, remainingLots: 0, status: 'Closed', exits: [exit(40, 1)] }),
    leg({ adviceName: 'BULL PUT X', side: 'BUY', entryPriceStart: 30, entryPriceEnd: 30, lots: 1, remainingLots: 0, status: 'Closed', exits: [exit(10, 1)] }),
  ];
  const calls = callsOf([report(rows)]);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].legs, 2);
  assert.equal(calls[0].realised, (60 - 20) * 65);
});

test('two strategies in one report are two calls', () => {
  assert.equal(callsOf([report([leg(), leg({ adviceName: 'PUT BUY NIFTY 2' })])]).length, 2);
});

test('a call is closed only when every leg is closed', () => {
  const rows = [
    leg({ remainingLots: 0, status: 'Closed', exits: [exit(150, 3)] }),
    leg({ side: 'SELL' }),
  ];
  assert.equal(callsOf([report(rows)])[0].state, 'Partly closed');
});

test('drafts, withdrawn reports and Cash reports are left out', () => {
  const rows = [leg()];
  assert.equal(callsOf([report(rows, { recipients: [] })]).length, 0);
  assert.equal(callsOf([report(rows, { voided: true })]).length, 0);
  assert.equal(callsOf([report(rows, { segment: 'Cash' })]).length, 0);
});

test('a leg with no entry price makes its call unmeasurable, not zero', () => {
  const [call] = callsOf([report([leg({ entryPriceStart: '', entryPriceEnd: '', remainingLots: 0, status: 'Closed', exits: [exit(150, 3)] })])]);
  assert.equal(call.measurable, false);
  assert.equal(call.realised, null);
  const s = summary([report([leg({ entryPriceStart: '', entryPriceEnd: '', remainingLots: 0, status: 'Closed', exits: [exit(150, 3)] })])]);
  assert.equal(s.hitRate, null);
  assert.equal(s.unmeasured, 1);
});

test('the summary counts hits, misses and the hit rate over closed calls only', () => {
  const closed = (name, price) => leg({ adviceName: name, remainingLots: 0, status: 'Closed', exits: [exit(price, 3)] });
  const s = summary([
    report([closed('A', 150), closed('B', 130), closed('C', 90), leg({ adviceName: 'D' })]),
  ]);
  assert.equal(s.calls, 4);
  assert.equal(s.closed, 3);
  assert.equal(s.open, 1);
  assert.equal(s.hits, 2);
  assert.equal(s.misses, 1);
  assert.equal(s.hitRate, 66.7);
  assert.equal(s.realised, (30 + 10 - 30) * 195);
  assert.equal(s.averageHit, 20 * 195);
  assert.equal(s.averageMiss, -30 * 195);
});

test('with nothing sent the summary is empty, not a division by zero', () => {
  const s = summary([]);
  assert.equal(s.calls, 0);
  assert.equal(s.hitRate, null);
  assert.equal(s.realised, 0);
});
