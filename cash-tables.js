// Cash Segment → Stock tables (Research Analyst and Admin). For each Cash product and frequency the
// analyst keeps one stock list per period:
//   1. At the period's month end, Excel 1: each stock (NSE symbol) with its month-end price.
//   2. On the next working day, after buying, Excel 2: the same stocks with the price paid.
//   NSE's closing price is fetched every weekday evening by the nse-prices Edge Function, so the
//   table shows each stock's return since buying, and the list's average.
// Product, Frequency and Period dropdowns switch between lists. A list is held for one, three or six
// months after its list date; a finished list shows the close of its last day.
// Database: migration 20261203020000_v2_cash_stock_tables.sql.
const CASH_TABLE_FREQUENCIES = ['Monthly', 'Quarterly', 'Half-Yearly'];
// The months a list can be made at the end of, by frequency.
const CASH_TABLE_MONTHS = {
  Monthly: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12],
  Quarterly: [3, 6, 9, 12],
  'Half-Yearly': [3, 9],
};
const CASH_TABLE_HOLD = { Monthly: 1, Quarterly: 3, 'Half-Yearly': 6 };
const CASH_TABLE_MONTH_NAMES = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec',
];
const CASH_TABLE_MAX_BYTES = 5 * 1024 * 1024;
// Column names accepted in the files, compared without case, spaces or punctuation, best first.
const CASH_TABLE_SYMBOL_HEADERS = [
  'symbol',
  'nsesymbol',
  'stocksymbol',
  'tradingsymbol',
  'tckrsymb',
  'ticker',
  'scrip',
  'stock',
  'stockcode',
  'code',
];
const CASH_TABLE_PRICE_HEADERS = {
  list: [
    'monthendprice',
    'monthendclose',
    'monthendcmp',
    'price',
    'closeprice',
    'closingprice',
    'close',
    'cmp',
    'ltp',
    'lastprice',
    'rate',
  ],
  buy: [
    'buyprice',
    'purchaseprice',
    'buyingprice',
    'buyrate',
    'purchaserate',
    'avgbuyprice',
    'averagebuyprice',
    'avgprice',
    'averageprice',
    'tradeprice',
    'executionprice',
    'price',
    'rate',
    'buy',
  ],
};
const cashTables = {
  view: 'reports', // the Cash Segment page shows 'reports' or 'tables'
  product: Object.keys(CASH_PRODUCTS)[0],
  frequency: 'Monthly',
  id: null, // the list showing
  lists: null, // every list (v2.cash_portfolio_lists), null until loaded
  rows: null, // the showing list's stocks, null while loading
  status: null, // NSE price status
  loading: false,
  busy: '', // 'list' | 'buy' | 'nse' | 'delete' while that is being done
  message: '',
  error: false,
};

// ───────────── reading the files ─────────────
const cashTableHeader = (value) =>
  String(value ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '');
// 'TCS', ' tcs ', 'NSE:TCS', 'TCS.NS', 'TCS-EQ' → 'TCS'
const cashTableSymbol = (value) =>
  String(value ?? '')
    .trim()
    .toUpperCase()
    .replace(/^NSE\s*:\s*/, '')
    .replace(/\.NS$/, '')
    .replace(/-EQ$/, '');
// 3412.5, '3,412.50', '₹ 3412.5', 'Rs. 3412.50' → 3412.5 (two decimals); anything else → NaN
function cashTablePrice(value) {
  if (typeof value === 'number')
    return Number.isFinite(value) ? Math.round(value * 100) / 100 : NaN;
  const text = String(value ?? '')
    .trim()
    .replace(/^(rs\.?|inr|₹)\s*/i, '')
    .replace(/[,\s₹]/g, '');
  if (!/^\d+(\.\d+)?$/.test(text)) return NaN;
  return Math.round(Number(text) * 100) / 100;
}
// A sheet's rows (arrays of cells) → [{ symbol, price }]. kind 'list' (month-end price) or 'buy'.
// The first filled row names the columns; a sheet of exactly two named columns is read as symbol
// and price whatever the names. Every problem row is reported, at most five at a time.
function cashTableRows(matrix, kind) {
  const filled = (row) => Array.isArray(row) && row.some((c) => String(c ?? '').trim() !== '');
  const headerAt = matrix.findIndex(filled);
  if (headerAt < 0) throw new Error('The file is empty.');
  const names = matrix[headerAt].map((c) => String(c ?? '').trim()),
    headers = names.map(cashTableHeader);
  const pick = (wanted, skip) => {
    for (const name of wanted) {
      const i = headers.indexOf(name);
      if (i >= 0 && i !== skip) return i;
    }
    return -1;
  };
  let symbolAt = pick(CASH_TABLE_SYMBOL_HEADERS, -1),
    priceAt = pick(CASH_TABLE_PRICE_HEADERS[kind], symbolAt);
  const named = headers.map((h, i) => (h ? i : -1)).filter((i) => i >= 0);
  if ((symbolAt < 0 || priceAt < 0) && named.length === 2) [symbolAt, priceAt] = named;
  const priceName = kind === 'buy' ? 'Buy price' : 'Price';
  if (symbolAt < 0 || priceAt < 0)
    throw new Error(
      `The first row must name two columns, Symbol and ${priceName}. This file's first row has: ${names.filter(Boolean).join(', ') || 'nothing'}.`,
    );
  const stocks = [],
    problems = [],
    seen = new Set();
  matrix.forEach((row, index) => {
    if (index <= headerAt || !filled(row)) return;
    const line = index + 1,
      symbol = cashTableSymbol(row[symbolAt]),
      price = cashTablePrice(row[priceAt]);
    if (!symbol) problems.push(`Row ${line}: no symbol.`);
    else if (!/^[A-Z0-9][A-Z0-9&._-]{0,19}$/.test(symbol))
      problems.push(
        `Row ${line}: "${String(row[symbolAt]).trim()}" is not an NSE symbol (for example TCS or M&M).`,
      );
    else if (seen.has(symbol)) problems.push(`Row ${line}: ${symbol} is listed twice.`);
    else if (!(price > 0))
      problems.push(
        `Row ${line}: ${symbol} has no ${priceName.toLowerCase()} (${String(row[priceAt] ?? '').trim() || 'blank'}).`,
      );
    else {
      seen.add(symbol);
      stocks.push({ symbol, price });
    }
  });
  if (problems.length)
    throw new Error(
      problems.slice(0, 5).join(' ') +
        (problems.length > 5 ? ` And ${problems.length - 5} more.` : ''),
    );
  if (!stocks.length) throw new Error('The file has no stocks under its first row.');
  if (stocks.length > 200)
    throw new Error(`A list can have at most 200 stocks; this file has ${stocks.length}.`);
  return stocks;
}
async function cashTablesRead(file, kind) {
  const extension = (file.name.split('.').pop() || '').toLowerCase();
  if (!['xlsx', 'xls', 'csv'].includes(extension))
    throw new Error('Choose an Excel (.xlsx or .xls) or CSV file.');
  if (file.size > CASH_TABLE_MAX_BYTES) throw new Error('The file must be 5 MB or smaller.');
  if (typeof quickLoadXlsx === 'function') await quickLoadXlsx();
  if (!window.XLSX)
    throw new Error('The spreadsheet reader could not load. Check your connection.');
  const workbook = XLSX.read(await file.arrayBuffer(), { type: 'array' }),
    sheet = workbook.Sheets[workbook.SheetNames[0]];
  if (!sheet) throw new Error('The file has no worksheet.');
  return cashTableRows(XLSX.utils.sheet_to_json(sheet, { header: 1, defval: '', raw: true }), kind);
}

// ───────────── dates, periods and returns ─────────────
const cashTablePad = (n) => String(n).padStart(2, '0');
// Today in India, 'YYYY-MM-DD'.
const cashTableToday = (now = Date.now()) =>
  new Date(now + 5.5 * 3600e3).toISOString().slice(0, 10);
const cashTableAddDays = (iso, days) => {
  const d = new Date(iso + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
};
// 'YYYY-MM' → its last day, the list date.
function cashTableListDate(period) {
  const [y, m] = period.split('-').map(Number);
  return new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
}
// The last day a list is held: one, three or six months after its list date.
function cashTableHoldingEnd(period, frequency) {
  const [y, m] = period.split('-').map(Number);
  return new Date(Date.UTC(y, m + CASH_TABLE_HOLD[frequency], 0)).toISOString().slice(0, 10);
}
// The list dates a file can be uploaded for, newest first, up to this month.
function cashTablePeriods(frequency, today = cashTableToday(), count = 12) {
  const months = CASH_TABLE_MONTHS[frequency] || [];
  let [y, m] = today.split('-').map(Number);
  const periods = [];
  for (let i = 0; periods.length < count && i < 240; i++) {
    if (months.includes(m)) periods.push(`${y}-${cashTablePad(m)}`);
    if (--m === 0) {
      m = 12;
      y--;
    }
  }
  return periods;
}
// The list date offered first: the newest one whose month end has come.
const cashTableDefaultPeriod = (frequency, today = cashTableToday()) =>
  cashTablePeriods(frequency, today).find((p) => cashTableListDate(p) <= today);
// '2026-11-30' → '30 Nov 2026'
function cashTableDate(iso) {
  if (!iso) return '';
  const [y, m, d] = String(iso).slice(0, 10).split('-').map(Number);
  return `${d} ${CASH_TABLE_MONTH_NAMES[m - 1]} ${y}`;
}
const cashTableMoney = (n) =>
  n == null || n === ''
    ? '—'
    : Number(n).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
// Percent from the buy price to the close; null without both.
const cashTableReturn = (buy, close) =>
  Number(buy) > 0 && Number(close) > 0 ? ((Number(close) - Number(buy)) / Number(buy)) * 100 : null;
function cashTablePercent(value) {
  if (value == null) return '—';
  const rounded = Math.round(value * 100) / 100;
  return (rounded > 0 ? '+' : rounded < 0 ? '−' : '') + Math.abs(rounded).toFixed(2) + '%';
}
const cashTableTone = (value) =>
  value == null || Math.round(value * 100) === 0
    ? ''
    : value > 0
      ? 'cash-return-up'
      : 'cash-return-down';
// The average return of the stocks that have both prices, each counted equally.
function cashTableAverage(rows) {
  const returns = rows
    .map((r) => cashTableReturn(r.buy_price, r.nse_close))
    .filter((r) => r != null);
  return {
    value: returns.length ? returns.reduce((a, b) => a + b, 0) / returns.length : null,
    count: returns.length,
  };
}

// ───────────── data ─────────────
async function cashTablesCall(name, args) {
  const { data, error } = await Api.sb.rpc(name, args);
  if (error) throw new Error(error.message);
  return data;
}
async function cashTablesFetchNse() {
  const { data, error } = await Api.sb.functions.invoke('nse-prices', {
    body: { action: 'refresh' },
  });
  if (error) {
    let message = error.message;
    try {
      message = (await error.context.json()).error || message;
    } catch {
      /* keep the generic message */
    }
    throw new Error(
      error.name === 'FunctionsFetchError' ? 'The NSE price service is not reachable.' : message,
    );
  }
  return data;
}
const cashTablesShowing = () =>
  (cashTables.lists || [])
    .filter((l) => l.product === cashTables.product && l.frequency === cashTables.frequency)
    .sort((a, b) => b.period.localeCompare(a.period));
async function cashTablesLoad() {
  if (cashTables.loading) return;
  cashTables.loading = true;
  try {
    const [lists, status] = await Promise.all([
      cashTablesCall('cash_portfolio_lists'),
      cashTablesCall('nse_price_status'),
    ]);
    cashTables.lists = lists || [];
    cashTables.status = status;
    const showing = cashTablesShowing();
    if (!showing.some((l) => l.id === cashTables.id)) cashTables.id = showing[0]?.id || null;
    const id = cashTables.id;
    const rows = id ? await cashTablesCall('cash_portfolio_table', { p_id: id }) : null;
    if (cashTables.id === id) cashTables.rows = rows || [];
  } catch (error) {
    cashTables.lists ??= [];
    cashTablesSay(error.message, true, false);
  } finally {
    cashTables.loading = false;
    cashTablesDraw();
  }
}
async function cashTablesOpen(id) {
  cashTables.id = id;
  cashTables.rows = null;
  cashTablesDraw();
  if (!id) return;
  try {
    const rows = await cashTablesCall('cash_portfolio_table', { p_id: id });
    if (cashTables.id === id) cashTables.rows = rows || [];
  } catch (error) {
    if (cashTables.id === id) cashTables.rows = [];
    cashTablesSay(error.message, true, false);
  }
  cashTablesDraw();
}
// What the price fetch did, as a sentence to add to a message. Never throws.
async function cashTablesFetchNote() {
  try {
    const result = await cashTablesFetchNse();
    if (result?.tradeDate)
      return (
        ` NSE closing prices of ${cashTableDate(result.tradeDate)} added.` +
        (result.notOnNse?.length ? ` Not found on NSE: ${result.notOnNse.join(', ')}.` : '')
      );
    return result?.datesRead?.length
      ? ' NSE closing prices added for finished lists.'
      : ' No list is being held now, so no NSE prices were needed.';
  } catch (error) {
    return ' NSE prices could not be fetched: ' + error.message;
  }
}

// ───────────── page ─────────────
function cashTablesSay(message, error = false, draw = true) {
  cashTables.message = message;
  cashTables.error = error;
  if (draw) cashTablesDraw();
}
function cashTablesDraw() {
  const box = document.querySelector('#cashTablesView');
  if (box) box.innerHTML = cashTablesInner();
}
const cashTablesSwitch = () =>
  `<div class="notification-toolbar cash-view-switch" role="group" aria-label="Cash Segment view">${[
    ['reports', 'Reports'],
    ['tables', 'Stock tables'],
  ]
    .map(
      ([view, label]) =>
        `<button type="button" class="filter-chip ${cashTables.view === view ? 'active' : ''}" aria-pressed="${cashTables.view === view}" data-cash-mode="${view}">${label}</button>`,
    )
    .join('')}</div>`;
function cashTablesInner() {
  const showing = cashTablesShowing(),
    list = showing.find((l) => l.id === cashTables.id) || null;
  return cashTablesPicker(showing) + cashTablesTableCard(list) + cashTablesUploadCard(list);
}
const cashTablePeriodLabel = (list) =>
  `List of ${cashTableDate(list.list_date)} (${list.stocks} ${list.stocks === 1 ? 'stock' : 'stocks'}${list.buy_date ? '' : ', not bought yet'})`;
function cashTablesNseLine() {
  const status = cashTables.status;
  if (!status) return '';
  const parts = [
    status.lastOk
      ? `NSE prices: closing prices of ${cashTableDate(status.lastOk.trade_date)}, fetched ${Api.fmt.stamp(status.lastOk.run_at)}.`
      : 'NSE prices: none fetched yet.',
  ];
  if (status.last?.error)
    parts.push(`The last try (${Api.fmt.stamp(status.last.run_at)}) failed: ${status.last.error}`);
  if (status.scheduled === false)
    parts.push(
      'The evening fetch is not scheduled yet, so prices change only with Update NSE prices.',
    );
  return esc(parts.join(' '));
}
function cashTablesPicker(showing) {
  const t = cashTables,
    option = (value, label, selected) =>
      `<option value="${esc(value)}"${selected ? ' selected' : ''}>${esc(label)}</option>`;
  const period = showing.length
    ? `<select data-ct="period">${showing.map((l) => option(l.id, cashTablePeriodLabel(l), l.id === t.id)).join('')}</select>`
    : `<select data-ct="period" disabled><option>${t.lists ? 'No lists yet' : 'Loading…'}</option></select>`;
  return `<article class="card panel cash-tables-card"><div class="panel-head"><div><p class="overline">Stock tables</p><h3>Cash stock tables</h3><p>Each list's stocks with the month-end price, the price they were bought at, and NSE's closing price.</p></div><button type="button" class="btn secondary" data-ct-refresh${t.busy ? ' disabled' : ''}>${t.busy === 'nse' ? 'Updating…' : 'Update NSE prices'}</button></div><div class="form-grid three"><label class="field">Product<select data-ct="product">${Object.entries(
    CASH_PRODUCTS,
  )
    .map(([code, name]) => option(code, name, code === t.product))
    .join(
      '',
    )}</select></label><label class="field">Frequency<select data-ct="frequency">${CASH_TABLE_FREQUENCIES.map((f) => option(f, f, f === t.frequency)).join('')}</select></label><label class="field">Period${period}</label></div><p class="research-message${t.error ? ' research-error' : ''}" role="${t.error ? 'alert' : 'status'}">${esc(t.message)}</p><p class="cash-tables-nse">${cashTablesNseLine()}</p></article>`;
}
function cashTablesRow(r) {
  const result = cashTableReturn(r.buy_price, r.nse_close),
    close =
      r.nse_close != null
        ? `${cashTableMoney(r.nse_close)}<small>${cashTableDate(r.nse_date)}</small>`
        : `<span class="muted">${r.not_on_nse ? 'Not found on NSE' : 'Waiting for NSE'}</span>`;
  return `<tr><td>${esc(r.row_no)}</td><td><b>${esc(r.symbol)}</b></td><td class="num">${cashTableMoney(r.month_end_price)}</td><td class="num">${r.buy_price == null ? '<span class="muted">—</span>' : cashTableMoney(r.buy_price)}</td><td class="num">${close}</td><td class="num ${cashTableTone(result)}">${cashTablePercent(result)}</td></tr>`;
}
function cashTablesTableCard(list) {
  const t = cashTables;
  if (!list) return '';
  const rows = t.rows,
    facts = [
      list.buy_date
        ? `Bought ${cashTableDate(list.buy_date)}`
        : `Not bought yet: upload the buy prices on the first working day after ${cashTableDate(list.list_date)}`,
      `held to ${cashTableDate(list.holding_end)}`,
    ],
    latest = (rows || [])
      .map((r) => r.nse_date)
      .filter(Boolean)
      .sort()
      .pop();
  if (latest) facts.push(`NSE close of ${cashTableDate(latest)}`);
  const body = !rows
    ? '<tr><td colspan="6" class="empty">Loading…</td></tr>'
    : rows.length
      ? rows.map(cashTablesRow).join('')
      : '<tr><td colspan="6" class="empty">No stocks.</td></tr>';
  const average = rows ? cashTableAverage(rows) : null,
    foot =
      average && average.count
        ? `<tfoot><tr><th colspan="5">Average return of ${average.count} ${average.count === 1 ? 'stock' : 'stocks'}, each counted equally</th><td class="num ${cashTableTone(average.value)}">${cashTablePercent(average.value)}</td></tr></tfoot>`
        : '';
  return `<article class="card panel cash-stock-card"><div class="panel-head"><div><p class="overline">${esc(list.list_file)}${list.buy_file ? ' · ' + esc(list.buy_file) : ''}</p><h3>${esc(cashProductName(list.product))} · ${esc(list.frequency)} · list of ${cashTableDate(list.list_date)}</h3><p>${esc(facts.join(' · '))}</p></div><button type="button" class="btn ghost" data-ct-delete${t.busy ? ' disabled' : ''}>Delete list</button></div><div class="table-wrap"><table class="table cash-stock-table"><thead><tr><th>#</th><th>Stock</th><th class="num">Month-end price</th><th class="num">Buy price</th><th class="num">NSE close</th><th class="num">Return</th></tr></thead><tbody>${body}</tbody>${foot}</table></div></article>`;
}
function cashTablesUploadCard(list) {
  const t = cashTables,
    today = cashTableToday(),
    chosen = cashTableDefaultPeriod(t.frequency, today),
    busy = t.busy ? ' disabled' : '';
  const listForm = `<form id="cashTableListForm" class="cash-tables-form"><h4>1. Month-end list</h4><p class="muted">An Excel or CSV file with two columns: <b>Symbol</b> (the NSE symbol, for example TCS) and <b>Price</b> (the month-end price). Uploading the same list date again replaces that list; buy prices already entered stay for the stocks still in it.</p><div class="form-grid"><label class="field">List date<select name="period">${cashTablePeriods(
    t.frequency,
    today,
  )
    .map(
      (p) =>
        `<option value="${p}"${p === chosen ? ' selected' : ''}>${cashTableDate(cashTableListDate(p))}</option>`,
    )
    .join(
      '',
    )}</select></label><label class="field">File<input name="file" type="file" accept=".xlsx,.xls,.csv" required></label></div><div class="cash-form-actions"><button class="btn primary"${busy}>${t.busy === 'list' ? 'Uploading…' : 'Upload list'}</button><button type="button" class="btn ghost" data-ct-sample="list">Sample file</button></div></form>`;
  let buyForm = `<div class="cash-tables-form"><h4>2. Buy prices</h4><p class="muted">Upload a month-end list first. Its buy prices go here on the first working day after the list date.</p></div>`;
  if (list) {
    const first = cashTableAddDays(list.list_date, 1),
      last = list.holding_end < today ? list.holding_end : today,
      value = list.buy_date || (today < first ? first : last);
    buyForm = `<form id="cashTableBuyForm" class="cash-tables-form"><h4>2. Buy prices for the list of ${cashTableDate(list.list_date)}</h4><p class="muted">The same stocks with the price each was bought at, on the first working day after the list date. Columns: <b>Symbol</b> and <b>Buy price</b>. Uploading again replaces every buy price of this list.</p><div class="form-grid"><label class="field">Buy date<input name="date" type="date" min="${first}" max="${last < first ? first : last}" value="${value}" required></label><label class="field">File<input name="file" type="file" accept=".xlsx,.xls,.csv" required></label></div><div class="cash-form-actions"><button class="btn primary"${busy}>${t.busy === 'buy' ? 'Uploading…' : 'Upload buy prices'}</button><button type="button" class="btn ghost" data-ct-sample="buy">Sample file</button></div></form>`;
  }
  return `<article class="card panel cash-tables-upload"><div class="panel-head"><div><p class="overline">Upload</p><h3>${esc(cashProductName(t.product))} · ${esc(t.frequency)}</h3><p>Files go to the product and frequency chosen above.</p></div></div><div class="cash-tables-forms">${listForm}${buyForm}</div></article>`;
}

// ───────────── actions ─────────────
async function cashTablesUploadList(form) {
  const file = form.elements.file.files[0],
    period = form.elements.period.value;
  if (!file) return cashTablesSay('Choose the file to upload.', true);
  cashTables.busy = 'list';
  cashTablesSay('Reading ' + file.name + '…');
  try {
    const stocks = await cashTablesRead(file, 'list');
    const saved = await cashTablesCall('save_cash_portfolio_list', {
      p_product: cashTables.product,
      p_frequency: cashTables.frequency,
      p_period: period,
      p_file_name: file.name,
      p_stocks: stocks,
    });
    cashTables.id = saved.id;
    let note =
      `Saved ${saved.stocks} stocks: ${cashProductName(cashTables.product)} · ${cashTables.frequency} · list of ${cashTableDate(cashTableListDate(period))}.` +
      (saved.buyPricesKept ? ` ${saved.buyPricesKept} buy prices kept.` : '');
    cashTablesSay(note + ' Fetching NSE prices…');
    note += await cashTablesFetchNote();
    cashTables.busy = '';
    await cashTablesLoad();
    cashTablesSay(note, /could not be fetched/.test(note));
  } catch (error) {
    cashTables.busy = '';
    cashTablesSay(error.message, true);
  }
}
async function cashTablesUploadBuy(form) {
  const file = form.elements.file.files[0],
    date = form.elements.date.value,
    id = cashTables.id;
  if (!file) return cashTablesSay('Choose the file to upload.', true);
  if (!date) return cashTablesSay('Enter the date the stocks were bought.', true);
  cashTables.busy = 'buy';
  cashTablesSay('Reading ' + file.name + '…');
  try {
    const stocks = await cashTablesRead(file, 'buy');
    const saved = await cashTablesCall('save_cash_portfolio_buy', {
      p_id: id,
      p_buy_date: date,
      p_file_name: file.name,
      p_stocks: stocks,
    });
    cashTables.busy = '';
    await cashTablesLoad();
    cashTablesSay(
      `Saved buy prices for ${saved.bought} ${saved.bought === 1 ? 'stock' : 'stocks'}, bought ${cashTableDate(date)}.` +
        (saved.notBought?.length
          ? ` No buy price in the file for: ${saved.notBought.join(', ')}.`
          : ''),
    );
  } catch (error) {
    cashTables.busy = '';
    cashTablesSay(error.message, true);
  }
}
async function cashTablesRefresh() {
  cashTables.busy = 'nse';
  cashTablesSay('Fetching NSE closing prices…');
  const note = (await cashTablesFetchNote()).trim();
  cashTables.busy = '';
  await cashTablesLoad();
  cashTablesSay(note, /could not be fetched/.test(note));
}
async function cashTablesDelete() {
  const list = cashTablesShowing().find((l) => l.id === cashTables.id);
  if (
    !list ||
    !confirm(
      `Delete the ${cashProductName(list.product)} ${list.frequency} list of ${cashTableDate(list.list_date)} with its buy prices? This cannot be undone.`,
    )
  )
    return;
  cashTables.busy = 'delete';
  cashTablesDraw();
  try {
    await cashTablesCall('delete_cash_portfolio', { p_id: list.id });
    cashTables.id = null;
    cashTables.busy = '';
    await cashTablesLoad();
    cashTablesSay('List deleted.');
  } catch (error) {
    cashTables.busy = '';
    cashTablesSay(error.message, true);
  }
}
function cashTablesSample(kind) {
  const text =
    kind === 'buy'
      ? 'Symbol,Buy price\r\nTCS,3420.50\r\nINFY,1531.00\r\nM&M,3010.25\r\n'
      : 'Symbol,Price\r\nTCS,3412.00\r\nINFY,1528.00\r\nM&M,2998.40\r\n';
  const url = URL.createObjectURL(new Blob([text], { type: 'text/csv' })),
    link = document.createElement('a');
  link.href = url;
  link.download = kind === 'buy' ? 'buy-prices-sample.csv' : 'month-end-list-sample.csv';
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

// ───────────── wiring ─────────────
if (typeof pages === 'object' && typeof pages.cashSegment === 'function') {
  const cashTablesReportsPage = pages.cashSegment;
  pages.cashSegment = () => {
    // A report open from the library, or a role without the workspace: the page as it was.
    if (
      (typeof cashSelectedId !== 'undefined' && cashSelectedId) ||
      !['ra', 'admin'].includes(state.role)
    )
      return cashTablesReportsPage();
    if (cashTables.view !== 'tables') return cashTablesSwitch() + cashTablesReportsPage();
    setTimeout(cashTablesLoad, 0); // fresh lists and prices each time the view is opened
    return cashTablesSwitch() + `<section id="cashTablesView">${cashTablesInner()}</section>`;
  };

  const content = document.querySelector('#content');
  content.addEventListener('click', (event) => {
    const mode = event.target.closest('[data-cash-mode]');
    if (mode) {
      cashTables.view = mode.dataset.cashMode;
      cashTables.message = '';
      cashTables.error = false;
      show('cashSegment');
      return;
    }
    if (event.target.closest('[data-ct-refresh]')) cashTablesRefresh();
    else if (event.target.closest('[data-ct-delete]')) cashTablesDelete();
    else {
      const sample = event.target.closest('[data-ct-sample]');
      if (sample) cashTablesSample(sample.dataset.ctSample);
    }
  });
  content.addEventListener('change', (event) => {
    const select = event.target.closest('select[data-ct]');
    if (!select) return;
    cashTables.message = '';
    cashTables.error = false;
    if (select.dataset.ct === 'period') return cashTablesOpen(select.value);
    if (select.dataset.ct === 'product') cashTables.product = select.value;
    if (select.dataset.ct === 'frequency') cashTables.frequency = select.value;
    cashTablesOpen(cashTablesShowing()[0]?.id || null);
  });
  content.addEventListener('submit', (event) => {
    if (event.target.id === 'cashTableListForm') {
      event.preventDefault();
      cashTablesUploadList(event.target);
    } else if (event.target.id === 'cashTableBuyForm') {
      event.preventDefault();
      cashTablesUploadBuy(event.target);
    }
  });
}
