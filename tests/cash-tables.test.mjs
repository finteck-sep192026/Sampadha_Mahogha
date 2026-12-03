// Cash stock tables: reading the analyst's Excel files, the list and holding dates, the returns,
// and NSE's end-of-day file. A wrong rule here shows a wrong price or return to the analyst.
import test from 'node:test';
import assert from 'node:assert/strict';
import { load } from './load.mjs';
import {
  latestCandidates,
  nseClosesFromCsv,
  nseDate,
  nseFileUrl,
  weekdaysBack,
} from '../supabase/functions/_shared/nse.ts';

const site = load('cash-segment.js', 'cash-tables.js');
const fn = (name) => site.get(name);
const plain = (value) => JSON.parse(JSON.stringify(value));
const rows = (matrix, kind = 'list') => plain(fn('cashTableRows')(matrix, kind));

test('a month-end list is read by its column names, in any order and case', () => {
  assert.deepEqual(
    rows([
      ['Month End Price', 'NSE Symbol'],
      [3412, 'TCS'],
      ['1,528.50', 'infy'],
    ]),
    [
      { symbol: 'TCS', price: 3412 },
      { symbol: 'INFY', price: 1528.5 },
    ],
  );
  assert.deepEqual(
    rows([
      ['Stock', 'Price'],
      ['M&M', '₹ 2,998.40'],
      ['BAJAJ-AUTO', 'Rs. 8812'],
    ]),
    [
      { symbol: 'M&M', price: 2998.4 },
      { symbol: 'BAJAJ-AUTO', price: 8812 },
    ],
  );
});

test('a buy file takes the buy price column, not another price', () => {
  assert.deepEqual(
    rows(
      [
        ['Symbol', 'Price', 'Buy Price'],
        ['TCS', 3412, 3420.5],
      ],
      'buy',
    ),
    [{ symbol: 'TCS', price: 3420.5 }],
  );
  assert.deepEqual(
    rows(
      [
        ['Symbol', 'Purchase price'],
        ['TCS', '3420.504'],
      ],
      'buy',
    ),
    [{ symbol: 'TCS', price: 3420.5 }],
  );
});

test('two columns with other names are read as symbol and price', () => {
  assert.deepEqual(
    rows([
      ['Scrip name', 'Value'],
      ['TCS', 3412],
    ]),
    [{ symbol: 'TCS', price: 3412 }],
  );
});

test('symbols written the usual other ways become NSE symbols; blank rows are skipped', () => {
  assert.deepEqual(
    rows([
      [],
      ['Symbol', 'Price'],
      ['NSE:TCS', 1],
      [],
      ['infy.ns', 2],
      ['  reliance-eq ', 3],
      ['', ''],
    ]).map((r) => r.symbol),
    ['TCS', 'INFY', 'RELIANCE'],
  );
});

test('problems are reported with the row number the analyst sees in Excel', () => {
  assert.throws(
    () =>
      rows([
        ['Symbol', 'Price'],
        ['TCS', 1],
        ['TCS', 2],
      ]),
    /Row 3: TCS is listed twice/,
  );
  assert.throws(
    () =>
      rows([
        ['Symbol', 'Price'],
        ['Tata Consultancy', 1],
      ]),
    /Row 2: "Tata Consultancy" is not an NSE symbol/,
  );
  assert.throws(
    () =>
      rows([
        ['Symbol', 'Price'],
        ['TCS', ''],
      ]),
    /Row 2: TCS has no price \(blank\)/,
  );
  assert.throws(
    () =>
      rows([
        ['Symbol', 'Price'],
        ['TCS', 'abc'],
      ]),
    /Row 2: TCS has no price \(abc\)/,
  );
  assert.throws(
    () =>
      rows(
        [
          ['Symbol', 'Buy price'],
          ['TCS', 0],
        ],
        'buy',
      ),
    /Row 2: TCS has no buy price/,
  );
  assert.throws(
    () =>
      rows([
        ['Name', 'Sector', 'Weight'],
        ['TCS', 'IT', 1],
      ]),
    /must name two columns, Symbol and Price.*Name, Sector, Weight/,
  );
  assert.throws(() => rows([]), /The file is empty/);
  assert.throws(() => rows([['Symbol', 'Price']]), /no stocks/);
});

test('more than five problems are counted, not all listed', () => {
  const matrix = [['Symbol', 'Price'], ...Array.from({ length: 8 }, (_, i) => ['S' + i, ''])];
  assert.throws(() => rows(matrix), /Row 6: S4 has no price \(blank\)\. And 3 more\./);
});

test('list dates are month ends, and lists are held one, three or six months', () => {
  const listDate = fn('cashTableListDate'),
    holdingEnd = fn('cashTableHoldingEnd');
  assert.equal(listDate('2026-11'), '2026-11-30');
  assert.equal(listDate('2027-02'), '2027-02-28');
  assert.equal(listDate('2028-02'), '2028-02-29');
  assert.equal(holdingEnd('2026-11', 'Monthly'), '2026-12-31');
  assert.equal(holdingEnd('2026-12', 'Monthly'), '2027-01-31');
  assert.equal(holdingEnd('2026-09', 'Quarterly'), '2026-12-31');
  assert.equal(holdingEnd('2026-12', 'Quarterly'), '2027-03-31');
  assert.equal(holdingEnd('2026-09', 'Half-Yearly'), '2027-03-31');
  assert.equal(holdingEnd('2027-03', 'Half-Yearly'), '2027-09-30');
});

test('only quarter ends are offered for quarterly lists, March and September for half-yearly', () => {
  const periods = (f, today) => plain(fn('cashTablePeriods')(f, today, 4));
  assert.deepEqual(periods('Monthly', '2026-12-03'), ['2026-12', '2026-11', '2026-10', '2026-09']);
  assert.deepEqual(periods('Quarterly', '2026-12-03'), [
    '2026-12',
    '2026-09',
    '2026-06',
    '2026-03',
  ]);
  assert.deepEqual(periods('Half-Yearly', '2026-12-03'), [
    '2026-09',
    '2026-03',
    '2025-09',
    '2025-03',
  ]);
  assert.deepEqual(periods('Monthly', '2027-01-15'), ['2027-01', '2026-12', '2026-11', '2026-10']);
});

test('the list date offered first is the newest month end that has come', () => {
  const first = fn('cashTableDefaultPeriod');
  assert.equal(first('Monthly', '2026-12-03'), '2026-11');
  assert.equal(first('Monthly', '2026-12-31'), '2026-12');
  assert.equal(first('Quarterly', '2026-12-03'), '2026-09');
  assert.equal(first('Half-Yearly', '2026-12-03'), '2026-09');
  assert.equal(first('Half-Yearly', '2026-03-31'), '2026-03');
});

test('returns are from the buy price to the close, and the average counts each stock once', () => {
  const ret = fn('cashTableReturn'),
    percent = fn('cashTablePercent');
  assert.equal(ret(100, 110), 10);
  assert.equal(ret(null, 110), null);
  assert.equal(ret(100, null), null);
  assert.equal(percent(1.976), '+1.98%');
  assert.equal(percent(-0.76), '−0.76%');
  assert.equal(percent(-0.004), '0.00%');
  assert.equal(percent(null), '—');
  assert.deepEqual(
    plain(
      fn('cashTableAverage')([
        { buy_price: 100, nse_close: 110 },
        { buy_price: 200, nse_close: 190 },
        { buy_price: null, nse_close: 5 },
        { buy_price: 50, nse_close: null },
      ]),
    ),
    { value: 2.5, count: 2 },
  );
});

// ───────────── NSE's end-of-day file ─────────────
const NSE_HEAD =
  'SYMBOL, SERIES, DATE1, PREV_CLOSE, OPEN_PRICE, HIGH_PRICE, LOW_PRICE, LAST_PRICE, CLOSE_PRICE, AVG_PRICE, TTL_TRD_QNTY, TURNOVER_LACS, NO_OF_TRADES, DELIV_QTY, DELIV_PER';
const nseLine = (symbol, series, date, close) =>
  `${symbol}, ${series}, ${date}, 1.00, 1.00, 1.00, 1.00, 1.00, ${close}, 1.00, 10, 1.00, 1, -, -`;

test('NSE file names and dates', () => {
  assert.equal(
    nseFileUrl('2026-12-02'),
    'https://nsearchives.nseindia.com/products/content/sec_bhavdata_full_02122026.csv',
  );
  assert.equal(nseDate('02-Dec-2026'), '2026-12-02');
  assert.equal(nseDate('2-jan-2027'), '2027-01-02');
  assert.equal(nseDate('2026-12-02'), '');
});

test('the close is read for the stocks asked for, EQ before other series, with the date inside the file', () => {
  const text = [
    NSE_HEAD,
    nseLine('TCS', 'BL', '27-Nov-2026', '3399.00'),
    nseLine('TCS', 'EQ', '27-Nov-2026', '3412.35'),
    nseLine('M&M', 'BE', '27-Nov-2026', '2998.4'),
    nseLine('INFY', 'EQ', '27-Nov-2026', '1528.00'),
    '',
  ].join('\r\n');
  // The file was named for Sunday 29 Nov but holds Friday's prices: the date comes from DATE1.
  const day = nseClosesFromCsv(text, new Set(['TCS', 'M&M', 'NOTLISTED']));
  assert.equal(day.tradeDate, '2026-11-27');
  assert.deepEqual(
    [...day.closes.values()],
    [
      { symbol: 'TCS', close: 3412.35, series: 'EQ' },
      { symbol: 'M&M', close: 2998.4, series: 'BE' },
    ],
  );
  assert.throws(() => nseClosesFromCsv('<html>not found</html>', new Set(['TCS'])), /layout/);
});

test('trading days are tried newest first, skipping weekends, and today only after 17:00 IST', () => {
  assert.deepEqual(weekdaysBack('2026-12-03', 3), ['2026-12-03', '2026-12-02', '2026-12-01']);
  assert.deepEqual(weekdaysBack('2026-11-30', 2), ['2026-11-30', '2026-11-27']);
  assert.deepEqual(weekdaysBack('2026-11-29', 1), ['2026-11-27']);
  // 15:30 IST on Thursday 3 Dec: today's file is not out yet.
  assert.equal(latestCandidates(new Date('2026-12-03T10:00:00Z'))[0], '2026-12-02');
  // 17:30 IST: today first.
  assert.deepEqual(latestCandidates(new Date('2026-12-03T12:00:00Z'), 3), [
    '2026-12-03',
    '2026-12-02',
    '2026-12-01',
  ]);
});
