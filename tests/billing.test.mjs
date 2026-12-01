// Subscription periods and the amount in words on an invoice: both are printed to a client.
import test from 'node:test';
import assert from 'node:assert/strict';
import { load } from './load.mjs';

const site = load('invoice.js', 'subscriptions.js');
const words = site.get('invoiceWords');
const period = site.get('subsAddPeriod');

test('a quarter ends the day before the same date three months on', () => {
  assert.equal(period('2026-11-06', 'Quarterly'), '2027-02-05');
  assert.equal(period('2026-12-01', 'Quarterly'), '2027-02-28');
});

test('a year ends the day before the same date next year', () => {
  assert.equal(period('2026-11-06', 'Annual'), '2027-11-05');
  assert.equal(period('2027-03-01', 'Annual'), '2028-02-29');
});

test('a renewal starts the day after the current end, across a month and a year', () => {
  const next = site.get('subsNextDay');
  assert.equal(next('2027-02-05'), '2027-02-06');
  assert.equal(next('2026-12-31'), '2027-01-01');
  assert.equal(next('2028-02-28'), '2028-02-29');
});

test('amounts in words use lakh and crore', () => {
  assert.equal(words(3000), 'Three thousand rupees only');
  assert.equal(words(96000), 'Ninety-six thousand rupees only');
  assert.equal(words(123456.5), 'One lakh twenty-three thousand four hundred fifty-six rupees and fifty paise only');
  assert.equal(words(10000000), 'One crore rupees only');
  assert.equal(words(25010019), 'Two crore fifty lakh ten thousand nineteen rupees only');
});

test('one rupee and one paisa are singular', () => {
  assert.equal(words(1), 'One rupee only');
  assert.equal(words(1.01), 'One rupee and one paisa only');
  assert.equal(words(2.01), 'Two rupees and one paisa only');
  assert.equal(words(0.5), 'Zero rupees and fifty paise only');
});

test('paise are rounded to two places, never shown as a long fraction', () => {
  assert.equal(words(9440.01), 'Nine thousand four hundred forty rupees and one paisa only');
  assert.equal(words(1015.075), 'One thousand fifteen rupees and eight paise only');
});
