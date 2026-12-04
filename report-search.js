// Search the reports list by segment, month, product and frequency (research-reports.js
// researchHistory()): clients on Reports received, the Research Analyst and Admin on Multi Segment
// and on Report search, a page listing every report, Cash and Multi.
//   Month: the month the report went to clients, or was made if not sent yet (India time).
//   Product: a Cash report's product (Telugu Titans … Micro Cap); a Multi report's tiers, from its
//   legs (Bronze … Rhodium). Frequency applies to Cash reports only.
const REPORT_SEARCH_FREQUENCIES = ['Monthly', 'Quarterly', 'Half-Yearly'];
const REPORT_SEARCH_TIERS = ['Bronze', 'Silver', 'Palladium', 'Platinum', 'Gold', 'Rhodium'];
const REPORT_SEARCH_MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
// One set of filters per page, kept while the page is open again.
const reportSearchState = {};

// 'YYYY-MM' in India time.
function reportSearchMonth(report) {
  const iso = report.sentAt || report.createdAt;
  if (!iso) return '';
  return new Date(Date.parse(iso) + 5.5 * 3600e3).toISOString().slice(0, 7);
}
const reportSearchMonthLabel = (ym) => {
  const [y, m] = ym.split('-').map(Number);
  return REPORT_SEARCH_MONTHS[m - 1] + ' ' + y;
};
// The products a report is for: its Cash product code, or its Multi legs' tiers.
function reportSearchProducts(report) {
  if (report.segment === 'Cash') return report.cashProduct ? [report.cashProduct] : [];
  return [...new Set((report.rows || []).map((leg) => leg.product).filter(Boolean))];
}
const reportSearchProductName = (code) =>
  typeof cashProductName === 'function' ? cashProductName(code) : code;

// The reports that match; empty filters match everything.
function reportSearchApply(reports, filters) {
  const f = filters || {};
  return reports.filter(
    (r) =>
      (!f.segment || r.segment === f.segment) &&
      (!f.month || reportSearchMonth(r) === f.month) &&
      (!f.product || reportSearchProducts(r).includes(f.product)) &&
      (!f.frequency || (r.segment === 'Cash' && r.frequency === f.frequency)),
  );
}
const reportSearchFilters = () => (reportSearchState[state.page] ||= {});

// The bar above the list. bySegment: whether Cash/Multi can be chosen (Multi Segment page: no).
function reportSearchBar(base, bySegment) {
  const f = reportSearchFilters(),
    shown = reportSearchApply(base, f),
    option = (value, label, chosen) =>
      `<option value="${esc(value)}"${value === chosen ? ' selected' : ''}>${esc(label)}</option>`;
  const months = [...new Set(base.map(reportSearchMonth).filter(Boolean))].sort().reverse();
  const segment = f.segment || (bySegment ? '' : 'Multi');
  const cashCodes = typeof CASH_PRODUCTS === 'object' ? Object.keys(CASH_PRODUCTS) : [];
  const products = [
    ...(segment !== 'Multi' ? cashCodes.map((c) => [c, reportSearchProductName(c)]) : []),
    ...(segment !== 'Cash' ? REPORT_SEARCH_TIERS.map((t) => [t, t + (segment ? '' : ' (Multi)')]) : []),
  ];
  const select = (key, label, items, all = 'All') =>
    `<label class="field">${label}<select data-report-filter="${key}">${option('', all, f[key] || '')}${items.map(([v, l]) => option(v, l, f[key] || '')).join('')}</select></label>`;
  return (
    '<div class="report-search">' +
    (bySegment ? select('segment', 'Segment', [['Cash', 'Cash'], ['Multi', 'Multi']]) : '') +
    select('month', 'Month', months.map((m) => [m, reportSearchMonthLabel(m)]), 'All months') +
    select('product', 'Product', products, 'All products') +
    (segment === 'Multi' ? '' : select('frequency', 'Frequency', REPORT_SEARCH_FREQUENCIES.map((x) => [x, x]))) +
    `<div class="report-search-count"><span>${shown.length} of ${base.length} ${base.length === 1 ? 'report' : 'reports'}</span>` +
    (Object.values(f).some(Boolean) ? '<button type="button" class="btn ghost" data-report-filter-clear>Clear</button>' : '') +
    '</div></div>'
  );
}

if (typeof pages === 'object') {
  // Report search: every report the RA or Admin can see, Cash and Multi, with all filters.
  pages.reportSearch = () =>
    '<section id="researchPreview"></section><section id="researchHistory">' + researchHistory() + '</section>';
  titles.reportSearch = 'Report search';
  NAV_GROUP_OF.reportSearch = 'Research';
  if (typeof NAV_ICONS === 'object') NAV_ICONS.reportSearch = 'history';
  for (const role of ['ra', 'admin']) {
    const at = nav[role].findIndex((x) => x[0] === 'multiReports');
    nav[role].splice(at >= 0 ? at + 1 : nav[role].length, 0, ['reportSearch', '⌕', 'Report search']);
  }

  const redraw = () => {
    const box = document.querySelector('#researchHistory');
    if (box) box.innerHTML = researchHistory();
  };
  const content = document.querySelector('#content');
  content.addEventListener('change', (event) => {
    const select = event.target.closest('select[data-report-filter]');
    if (!select) return;
    const f = reportSearchFilters();
    f[select.dataset.reportFilter] = select.value;
    // A product or frequency from the other segment no longer applies.
    if (select.dataset.reportFilter === 'segment') {
      if (f.segment === 'Multi') f.frequency = '';
      const cash = typeof CASH_PRODUCTS === 'object' && f.product in CASH_PRODUCTS;
      if ((f.segment === 'Multi' && cash) || (f.segment === 'Cash' && f.product && !cash)) f.product = '';
    }
    redraw();
  });
  content.addEventListener('click', (event) => {
    if (!event.target.closest('[data-report-filter-clear]')) return;
    reportSearchState[state.page] = {};
    redraw();
  });
}
