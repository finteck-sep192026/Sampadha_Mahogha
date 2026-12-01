// Multi Segment Quick input: the compact basket line an analyst types becomes legs that are
// signed, filed with CARE PaRRVA and emailed to brokers, so a misread here is a wrong order.
import test from 'node:test';
import assert from 'node:assert/strict';
import { load } from './load.mjs';

const site = load('research-reports.js', 'multi-quick-input.js');
// "Today" is fixed so expiry rules do not depend on the day the tests run: 1 Dec 2026, IST.
site.run("researchDefaultPublished = () => '2026-12-01T10:00'");
const plain = (value) => JSON.parse(JSON.stringify(value));
const lines = (text) => plain(site.get('quickBasketLines')(text));
const leg = (text, intraday) => plain(site.get('quickParseLeg')(text, 'Line 1: ', intraday));
const expiry = (day, month) => site.get('quickExpiry')(day, month, 'Line 1: ');

test('one leg on one line is kept as typed, upper-cased', () => {
  assert.deepEqual(lines('CB Nifty 03Dec 24000C+3 @120-125 T180 SL95'), [
    'CB NIFTY 03DEC 24000C+3 @120-125 T180 SL95',
  ]);
});

test('two legs typed on one line are split after the first stop-loss', () => {
  assert.deepEqual(lines('CB Nifty 03Dec 24000C+3 @120 T180 SL95 PB Nifty 03Dec 23500P+1 @90'), [
    'CB NIFTY 03DEC 24000C+3 @120 T180 SL95',
    'PB NIFTY 03DEC 23500P+1 @90',
  ]);
});

test('prices typed on the next line join the leg above', () => {
  assert.deepEqual(lines('CB Nifty 03Dec 24000C+3\n@120-125 T180 SL95'), [
    'CB NIFTY 03DEC 24000C+3 @120-125 T180 SL95',
  ]);
});

test('thousands commas, the rupee sign, long dashes and spelled-out words are normalised', () => {
  assert.deepEqual(lines('CB Nifty 03Dec 24,000C+3 @₹120–125 target 180 stop-loss: 95'), [
    'CB NIFTY 03DEC 24000C+3 @120-125 T 180 SL 95',
  ]);
});

test('two prices joined by a comma are never read as one large number', () => {
  const [text] = lines('CB Nifty 03Dec 24000C+3 @120,125 T1,250');
  assert.equal(text, 'CB NIFTY 03DEC 24000C+3 @120 125 T1250');
  assert.throws(() => leg(text), /could not read "125"/);
});

test('a full leg is read into its twelve parts', () => {
  assert.deepEqual(leg('CB NIFTY 03DEC 24000C+3 @120-125 T180 SL95'), [
    'CB', 'NIFTY', '03', 'DEC', '24000', 'C', '+', '3', '120', '125', '180', '95',
  ]);
});

test('a sell leg with CE/PE spelling and no prices is accepted when not intraday', () => {
  assert.deepEqual(leg('BP SHRIRAMFIN 29DEC 850PE-2'), [
    'BP', 'SHRIRAMFIN', '29', 'DEC', '850', 'P', '-', '2', null, null, null, null,
  ]);
});

test('a single entry price leaves the end of the range empty', () => {
  const parts = leg('PB BANKNIFTY 29DEC 52000P+1 @210 SL150');
  assert.deepEqual(parts.slice(8), ['210', null, null, '150']);
});

test('an intraday leg without an entry price is refused', () => {
  assert.throws(() => leg('CB NIFTY 03DEC 24000C+3 T180 SL95', 'YES'), /intraday leg needs @ entry price/);
});

test('a typo in a price is reported, never read as a shorter number', () => {
  // T18O ends in the letter O: it must not be taken as a target of 18.
  assert.throws(() => leg('CB NIFTY 03DEC 24000C+3 @120 T18O SL95'), /could not read/);
});

test('a line that is not in the basket format names the format', () => {
  assert.throws(() => leg('BUY NIFTY 24000 CALL'), /use the format CB Nifty 03Nov/);
});

test('an unknown strategy prefix is refused', () => {
  assert.throws(() => leg('XX NIFTY 03DEC 24000C+3 @120'), /use the format/);
});

test('an expiry this month is this year', () => {
  assert.equal(expiry('03', 'Dec'), '2026-12-03');
});

test('a month already behind us is next year (06Jan typed in December)', () => {
  assert.equal(expiry('06', 'Jan'), '2027-01-06');
});

test('an expiry before today is refused', () => {
  site.run("researchDefaultPublished = () => '2026-12-15T10:00'");
  try {
    assert.throws(() => expiry('03', 'Dec'), /is in the past/);
  } finally {
    site.run("researchDefaultPublished = () => '2026-12-01T10:00'");
  }
});

test('a date that does not exist is refused', () => {
  assert.throws(() => expiry('31', 'Feb'), /is not a real date/);
  assert.throws(() => expiry('03', 'Dez'), /expiry month Dez is not valid/);
});

// The weekly master lists monthly contracts; a weekly expiry borrows the month's lot size.
const master = {
  NIFTY: [
    { lot: 75, exchange: 'NSE', instrument: 'OPTIDX', ticker: 'NIFTY', expiry: '2026-12-29' },
    { lot: 75, exchange: 'NSE', instrument: 'OPTIDX', ticker: 'NIFTY', expiry: '2027-01-26' },
  ],
  SHRIRAMFIN: [
    { lot: 825, exchange: 'NSE', instrument: 'OPTSTK', ticker: 'SHRIRAMFIN', expiry: '2026-12-29' },
  ],
};
const contract = (symbol, iso) => plain(site.get('quickContract')(master, symbol, iso, 'Line 1: '));

test('the monthly expiry itself is found exactly', () => {
  assert.equal(contract('NIFTY', '2026-12-29').lot, 75);
});

test('a weekly expiry on the usual weekday takes the month contract', () => {
  // 29 Dec 2026 and 26 Jan 2027 are Tuesdays, so Tuesday 8 Dec is a valid weekly expiry.
  assert.equal(contract('NIFTY', '2026-12-08').expiry, '2026-12-29');
});

test('a weekly expiry on the wrong weekday is refused', () => {
  assert.throws(() => contract('NIFTY', '2026-12-10'), /weekly options expire on Tuesdays/);
});

test('a stock option cannot take a weekly expiry', () => {
  assert.throws(() => contract('SHRIRAMFIN', '2026-12-08'), /expire monthly only/);
});

test('a symbol or month missing from the master is refused', () => {
  assert.throws(() => contract('TCS', '2026-12-29'), /TCS is not in the weekly master/);
  assert.throws(() => contract('NIFTY', '2027-03-30'), /has no NIFTY contract for Mar 2027/);
});

test('instrument codes follow the exchange', () => {
  const instrument = site.get('quickInstrument');
  assert.equal(instrument({ exchange: 'NSE', instrument: 'OPTIDX', ticker: 'NIFTY' }, 'NIFTY'), 'OPTIDX');
  assert.equal(instrument({ exchange: 'BSE', instrument: 'IO', ticker: 'SENSEX' }, 'BSX'), 'IDO');
  assert.equal(instrument({ exchange: 'BSE', instrument: '', ticker: 'RELIANCE' }, 'RELIANCE'), 'STO');
  assert.equal(instrument({ exchange: 'NSE', instrument: '', ticker: 'TCS' }, 'TCS'), 'OPTSTK');
});

test('master dates are read in the forms exchanges use', () => {
  const date = site.get('quickMasterDate');
  assert.equal(date('2026-12-29'), '2026-12-29');
  assert.equal(date('29-Dec-2026'), '2026-12-29');
  assert.equal(date('29/12/26'), '2026-12-29');
  assert.equal(date('31/02/2026'), '');
  assert.equal(date('soon'), '');
});
