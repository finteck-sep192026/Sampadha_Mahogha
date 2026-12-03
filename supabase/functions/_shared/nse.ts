// NSE's free end-of-day file, "Full Bhavcopy and Security Deliverable data", one per trading day:
//   https://nsearchives.nseindia.com/products/content/sec_bhavdata_full_DDMMYYYY.csv
// Header: SYMBOL, SERIES, DATE1, PREV_CLOSE, OPEN_PRICE, HIGH_PRICE, LOW_PRICE, LAST_PRICE,
//         CLOSE_PRICE, AVG_PRICE, TTL_TRD_QNTY, TURNOVER_LACS, NO_OF_TRADES, DELIV_QTY, DELIV_PER
// Seen on 3 Dec 2026: the day's file is out by 17:45 IST; a Saturday gives 404; a Sunday's file
// can exist and hold Friday's prices, so the trading date is read from DATE1, never the file name.
// NSE drops requests that do not look like a browser's, so callers send a browser User-Agent.
// Kept free of Deno APIs so the tests can load it in Node.

export const NSE_USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';

export function nseFileUrl(isoDate: string): string {
  const [y, m, d] = isoDate.split('-');
  return `https://nsearchives.nseindia.com/products/content/sec_bhavdata_full_${d}${m}${y}.csv`;
}

// The series that count for a stock, best first: EQ, then trade-for-trade (BE, BZ), then SME.
const SERIES_ORDER = ['EQ', 'BE', 'BZ', 'SM', 'ST'];
const seriesRank = (series: string) => {
  const i = SERIES_ORDER.indexOf(series);
  return i < 0 ? SERIES_ORDER.length : i;
};
const MONTHS = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];

// '02-Dec-2026' → '2026-12-02'; anything else → ''.
export function nseDate(text: string): string {
  const match = /^(\d{1,2})-([A-Za-z]{3})-(\d{4})$/.exec(text.trim());
  if (!match) return '';
  const month = MONTHS.indexOf(match[2].toUpperCase()) + 1;
  if (!month) return '';
  return `${match[3]}-${String(month).padStart(2, '0')}-${match[1].padStart(2, '0')}`;
}

export type NseClose = { symbol: string; close: number; series: string };
export type NseDay = { tradeDate: string; closes: Map<string, NseClose> };

// Reads one file: its trading date and, for the symbols asked for, the close of the series that
// counts. Throws if the file is not NSE's price file.
export function nseClosesFromCsv(text: string, wanted: Set<string>): NseDay {
  const lines = text.split(/\r?\n/);
  const head = (lines[0] ?? '').split(',').map((h) => h.trim().toUpperCase());
  const at = (name: string) => head.indexOf(name);
  const iSymbol = at('SYMBOL'),
    iSeries = at('SERIES'),
    iDate = at('DATE1'),
    iClose = at('CLOSE_PRICE');
  if (iSymbol < 0 || iSeries < 0 || iDate < 0 || iClose < 0)
    throw new Error('NSE sent a file in a layout this portal does not know');
  const dates = new Map<string, number>();
  const closes = new Map<string, NseClose>();
  for (const line of lines.slice(1)) {
    if (!line.trim()) continue;
    const cells = line.split(',').map((c) => c.trim());
    const date = nseDate(cells[iDate] ?? '');
    if (date) dates.set(date, (dates.get(date) ?? 0) + 1);
    const symbol = (cells[iSymbol] ?? '').toUpperCase();
    if (!wanted.has(symbol)) continue;
    const series = (cells[iSeries] ?? '').toUpperCase();
    const close = Number(cells[iClose]);
    if (!Number.isFinite(close) || close <= 0) continue;
    const current = closes.get(symbol);
    if (!current || seriesRank(series) < seriesRank(current.series))
      closes.set(symbol, { symbol, close: Math.round(close * 100) / 100, series });
  }
  // Every row carries the same date; the most common one is taken in case a row is odd.
  const tradeDate = [...dates.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? '';
  if (!tradeDate) throw new Error('NSE sent a price file with no trading date');
  return { tradeDate, closes };
}

// Now in India: the date as YYYY-MM-DD and the hour.
export function istNow(now = new Date()): { date: string; hour: number } {
  const ist = new Date(now.getTime() + 5.5 * 3600e3);
  return { date: ist.toISOString().slice(0, 10), hour: ist.getUTCHours() };
}

// Weekdays from `fromIso` going back, newest first, at most `count` of them.
export function weekdaysBack(fromIso: string, count: number): string[] {
  const days: string[] = [];
  const day = new Date(fromIso + 'T00:00:00Z');
  for (let i = 0; days.length < count && i < count * 2 + 7; i++) {
    const weekday = day.getUTCDay();
    if (weekday !== 0 && weekday !== 6) days.push(day.toISOString().slice(0, 10));
    day.setUTCDate(day.getUTCDate() - 1);
  }
  return days;
}

// Files to try for the latest prices: today once NSE can have published it (17:00 IST), then
// earlier weekdays.
export function latestCandidates(now = new Date(), count = 6): string[] {
  const { date, hour } = istNow(now);
  return weekdaysBack(date, count + 1)
    .filter((d) => d !== date || hour >= 17)
    .slice(0, count);
}
