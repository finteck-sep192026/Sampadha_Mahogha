// The 19-column advice rows (CARE PaRRVA Strategy format). Every rule here stops a leg that
// PaRRVA would reject, or one that would be signed and sent with a swapped target or stop-loss.
import test from 'node:test';
import assert from 'node:assert/strict';
import { load } from './load.mjs';

const site = load('research-reports.js');
site.run("researchDefaultPublished = () => '2026-12-01T10:00'");
const HEADER =
  'ProductName,AdviceName,ExchangeName,StrategyName,IfIntraday,PriceType,BuyOrSell,Instrument,CEorPE,ContractName,ContractExpiryDate,EntryPriceStart,EntryPriceEnd,Lot,TargetPrice,StopLoss,ExitPrice,OptionStrikePrice,LegId';
const GOOD = {
  ProductName: 'Bronze',
  AdviceName: 'CALL BUY NIFTY 261201-1000',
  ExchangeName: 'NSE',
  StrategyName: 'CALL BUY',
  IfIntraday: 'NO',
  PriceType: 'CMP',
  BuyOrSell: 'BUY',
  Instrument: 'OPTIDX',
  CEorPE: 'CE',
  ContractName: 'NIFTY',
  ContractExpiryDate: '2026-12-29',
  EntryPriceStart: '120',
  EntryPriceEnd: '125',
  Lot: '3',
  TargetPrice: '180',
  StopLoss: '95',
  ExitPrice: '',
  OptionStrikePrice: '24000',
  LegId: '1',
};
const row = (changes = {}) => {
  const values = { ...GOOD, ...changes };
  return HEADER.split(',').map((name) => values[name]).join(',');
};
const parse = (...rows) =>
  JSON.parse(JSON.stringify(site.get('researchCsvRowsFromText')([HEADER, ...rows].join('\n'))));
const refuses = (changes, message) => assert.throws(() => parse(row(changes)), message);

test('a valid option leg is read with numbers as numbers', () => {
  const [leg] = parse(row());
  assert.equal(leg.side, 'BUY');
  assert.equal(leg.symbol, 'NIFTY');
  assert.equal(leg.expiry, '2026-12-29');
  assert.equal(leg.strike, 24000);
  assert.equal(leg.option, 'CE');
  assert.equal(leg.lots, 3);
  assert.equal(leg.entryPriceStart, 120);
  assert.equal(leg.entryPriceEnd, 125);
  assert.equal(leg.t1, 180);
  assert.equal(leg.stopLoss, 95);
});

test('a byte-order mark, quoted cells and Windows line endings are accepted', () => {
  const text = '﻿' + HEADER + '\r\n' + row({ AdviceName: '"CALL BUY, NIFTY"' }) + '\r\n';
  const [leg] = JSON.parse(JSON.stringify(site.get('researchCsvRowsFromText')(text)));
  assert.equal(leg.adviceName, 'CALL BUY, NIFTY');
});

test('column order does not matter, a missing column is named', () => {
  const names = HEADER.split(',').reverse(),
    values = { ...GOOD },
    text = names.join(',') + '\n' + names.map((name) => values[name]).join(',');
  assert.equal(JSON.parse(JSON.stringify(site.get('researchCsvRowsFromText')(text)))[0].lots, 3);
  assert.throws(
    () => site.get('researchCsvRowsFromText')(HEADER.replace(',LegId', '') + '\n' + row()),
    /Missing CSV columns: LegId/,
  );
});

test('prices may all be blank when the leg is not intraday', () => {
  const [leg] = parse(row({ EntryPriceStart: '', EntryPriceEnd: '', TargetPrice: '', StopLoss: '' }));
  assert.equal(leg.price, '');
  assert.equal(leg.t1, '');
});

test('a target or stop-loss of 0 means none', () => {
  const [leg] = parse(row({ TargetPrice: '0', StopLoss: '0' }));
  assert.equal(leg.t1, '');
  assert.equal(leg.stopLoss, '');
});

test('an intraday leg needs an entry price', () => {
  refuses({ IfIntraday: 'YES', EntryPriceStart: '', EntryPriceEnd: '' }, /intraday leg needs an entry price/);
});

test('one entry price without the other is refused', () => {
  refuses({ EntryPriceEnd: '' }, /must both be positive numbers, or both blank/);
});

test('a BUY with its target below or its stop-loss above the entry is refused', () => {
  refuses({ TargetPrice: '110' }, /for BUY the target must be above the entry price/);
  refuses({ StopLoss: '130' }, /for BUY the stop-loss must be below the entry price/);
  refuses({ EntryPriceStart: '125', EntryPriceEnd: '120' }, /for BUY, EntryPriceStart is the lower price/);
});

test('a SELL is checked the other way round', () => {
  const sell = { BuyOrSell: 'SELL', EntryPriceStart: '125', EntryPriceEnd: '120' };
  assert.equal(parse(row({ ...sell, TargetPrice: '80', StopLoss: '160' }))[0].side, 'SELL');
  refuses({ ...sell, TargetPrice: '180', StopLoss: '160' }, /for SELL the target must be below the entry price/);
  refuses({ ...sell, TargetPrice: '80', StopLoss: '95' }, /for SELL the stop-loss must be above the entry price/);
  refuses({ BuyOrSell: 'SELL', TargetPrice: '', StopLoss: '' }, /for SELL, EntryPriceStart is the higher price/);
});

test('an expiry in the past or in the wrong format is refused', () => {
  refuses({ ContractExpiryDate: '2026-11-24' }, /ContractExpiryDate is in the past/);
  refuses({ ContractExpiryDate: '29-12-2026' }, /must be a date in YYYY-MM-DD format/);
});

test('an option needs CE or PE and a strike; a future must have neither', () => {
  refuses({ CEorPE: '' }, /CEorPE must be CE or PE for options/);
  refuses({ OptionStrikePrice: '0' }, /OptionStrikePrice must be a positive number/);
  refuses({ Instrument: 'FUTIDX' }, /Leave CEorPE and OptionStrikePrice empty for futures/);
  assert.equal(parse(row({ Instrument: 'FUTIDX', CEorPE: '', OptionStrikePrice: '' }))[0].strike, null);
});

test('exchange, side, price type, lot and leg id are validated', () => {
  refuses({ ExchangeName: 'MCX' }, /ExchangeName must be NSE or BSE/);
  refuses({ BuyOrSell: 'HOLD' }, /BuyOrSell must be BUY or SELL/);
  refuses({ PriceType: 'MKT' }, /PriceType must be PR, CMP or FP/);
  refuses({ Lot: '1.5' }, /Lot must be a positive whole number/);
  refuses({ LegId: '0' }, /LegId must be a positive whole number/);
  refuses({ IfIntraday: 'MAYBE' }, /IfIntraday must be YES or NO/);
  refuses({ Instrument: 'IDO' }, /Instrument must be .* for NSE/);
});

test('legs of one strategy must agree, and their leg ids must differ', () => {
  assert.equal(parse(row(), row({ LegId: '2', BuyOrSell: 'SELL', EntryPriceStart: '125', EntryPriceEnd: '120', TargetPrice: '', StopLoss: '' })).length, 2);
  assert.throws(() => parse(row(), row()), /Leg 2: LegId 1 is used more than once/);
  assert.throws(() => parse(row(), row({ LegId: '2', IfIntraday: 'YES' })), /must have the same ProductName/);
});

test('an empty file and a file over 50 rows are refused', () => {
  assert.throws(() => site.get('researchCsvRowsFromText')(HEADER), /at least one recommendation/);
  const many = Array.from({ length: 51 }, (_, i) => row({ LegId: String(i + 1) }));
  assert.throws(() => parse(...many), /maximum of 50 recommendation rows/);
});
