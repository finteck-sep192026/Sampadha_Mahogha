// Search and export for every list in the portal.
//
// Each table shown in the page gets a small bar above it: a search box that filters its rows as
// you type, and an Export button that downloads the rows now showing as a CSV file (opens in
// Excel). It works on whatever a page renders, so new lists get it without any code of their own.
// Tables that are part of a form being filled in (the leg entry grid) are left alone. The audit
// trail and the email list are cards, not tables, and are covered too (TABLE_TOOLS_LISTS).
const tableToolsQueries = new Map(); // page + table position → what was typed, kept across re-renders

const tableToolsRows = (table) =>
  [...table.querySelectorAll('tbody > tr')].filter((tr) => !tr.querySelector('td.empty, td[colspan]'));

// A cell as plain text: no buttons or inputs, and the small second lines joined with " · ".
function tableToolsCellText(cell) {
  const copy = cell.cloneNode(true);
  copy.querySelectorAll('button, form, input, select, textarea, svg').forEach((x) => x.remove());
  copy.querySelectorAll('small, br').forEach((x) => x.before(' · '));
  return copy.textContent
    .replace(/\s+/g, ' ')
    .replace(/^[\s·]+|[\s·]+$/g, '')
    .replace(/( · )+/g, ' · ');
}

// A list the bar can work on: a table, or a list of cards (audit trail, email delivery).
//   { rows, heads, cells(row), search }  search false: the page has its own filters, so export only
const TABLE_TOOLS_LISTS = {
  '.activity-row': {
    heads: ['Event', 'Reference and person', 'When'],
    cells: (row) => ['b', 'small', 'time'].map((q) => tableToolsCellText(row.querySelector(q) || document.createElement('i'))),
    search: true,
  },
  '.email-item': {
    heads: ['Mail', 'Subject', 'Sender', 'To', 'PAN and mobile', 'Sent', 'Status'],
    cells: (row) => {
      const text = (q) => [...row.querySelectorAll(q)].map(tableToolsCellText);
      const small = text('small:not(.stamp)');
      return [row.dataset.mail || '', text('b')[0] || '', small[0] || '', (small[1] || '').replace(/^To:\s*/, ''), small[2] || '', text('small.stamp')[0] || '', text('.status')[0] || ''];
    },
    search: false,
  },
};
const tableToolsShowing = (row) => !row.hidden && getComputedStyle(row).display !== 'none';

function tableToolsApply(bar, list) {
  const input = bar.querySelector('input'),
    query = input ? input.value.trim().toLowerCase() : '',
    rows = list.rows();
  let shown = 0;
  for (const row of rows) {
    if (input) {
      const hide = query !== '' && !row.textContent.toLowerCase().includes(query);
      if (row.hidden !== hide) row.hidden = hide;
    }
    if (tableToolsShowing(row)) shown++;
  }
  const count = bar.querySelector('[data-table-count]'),
    text = shown < rows.length ? `${shown} of ${rows.length}` : `${rows.length} ${rows.length === 1 ? 'row' : 'rows'}`;
  if (count.textContent !== text) count.textContent = text;
  bar.querySelector('button').disabled = !shown;
}

function tableToolsExport(list) {
  const heads = list.heads(),
    rows = list.rows().filter(tableToolsShowing).map(list.cells),
    // A column that holds only buttons (Actions) has nothing to export.
    keep = heads.map((_, i) => rows.some((r) => r[i])),
    // A leading = + - or @ would run as a formula in a spreadsheet, so such a cell is quoted as text.
    cell = (v) => `"${(/^[=+\-@]/.test(v) ? "'" + v : v).replace(/"/g, '""')}"`,
    line = (cells) => cells.filter((_, i) => keep[i]).map((v) => cell(v || '')).join(','),
    csv = '\ufeff' + [line(heads), ...rows.map(line)].join('\r\n'),
    link = document.createElement('a'),
    stamp = new Date(Date.now() + 5.5 * 3600e3).toISOString().slice(0, 10);
  link.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
  link.download = `sampadha-${String(titles[state.page] || state.page || 'list')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')}-${stamp}.csv`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
  if (typeof toast === 'function') toast(`Exported ${rows.length} ${rows.length === 1 ? 'row' : 'rows'}`);
}

function tableToolsAttach(holder, key, list) {
  let bar = holder.previousElementSibling;
  if (!bar?.matches('.table-tools')) {
    if (!list.rows().length) return; // nothing to search or export yet
    bar = document.createElement('div');
    bar.className = 'table-tools';
    bar.innerHTML =
      (list.search
        ? '<label class="table-tools-search"><span class="sr-only">Search this list</span><input type="search" placeholder="Search this list" autocomplete="off"></label>'
        : '') +
      '<span data-table-count role="status"></span><button type="button" class="btn secondary">Export</button>';
    holder.before(bar);
    const input = bar.querySelector('input');
    if (input) {
      input.value = tableToolsQueries.get(key) || '';
      input.addEventListener('input', () => {
        tableToolsQueries.set(key, input.value);
        tableToolsApply(bar, list);
      });
    }
    bar.querySelector('button').addEventListener('click', () => tableToolsExport(list));
  }
  tableToolsApply(bar, list);
}

function tableToolsScan() {
  const content = document.querySelector('#content');
  [...content.querySelectorAll('table.table')].forEach((table, index) => {
    if (table.closest('form') || !table.querySelector('thead')) return;
    tableToolsAttach(table.closest('.table-wrap') || table, state.page + ':' + index, {
      rows: () => tableToolsRows(table),
      heads: () => [...table.querySelectorAll('thead th')].map(tableToolsCellText),
      cells: (tr) => [...tr.children].map(tableToolsCellText),
      search: true,
    });
  });
  // Card lists long enough to need it (a short "recent activity" card is left as it is).
  for (const [selector, kind] of Object.entries(TABLE_TOOLS_LISTS)) {
    const holders = new Set([...content.querySelectorAll(selector)].map((row) => row.parentElement));
    [...holders].forEach((holder, index) => {
      const rows = () => [...holder.children].filter((x) => x.matches(selector));
      if (rows().length < 8 && !holder.previousElementSibling?.matches('.table-tools')) return;
      tableToolsAttach(holder, state.page + ':' + selector + index, {
        rows,
        heads: () => kind.heads,
        cells: kind.cells,
        search: kind.search,
      });
    });
  }
}

// Pages redraw themselves by replacing HTML, so watch for it rather than hook each page. The email
// list filters itself by hiding rows, so attribute changes are watched too, to keep the count right.
let tableToolsQueued = false;
new MutationObserver((changes) => {
  if (tableToolsQueued || changes.every((c) => c.target.closest?.('.table-tools'))) return;
  tableToolsQueued = true;
  requestAnimationFrame(() => {
    tableToolsQueued = false;
    tableToolsScan();
  });
}).observe(document.querySelector('#content'), {
  childList: true,
  subtree: true,
  attributes: true,
  attributeFilter: ['hidden', 'style', 'class'],
});
