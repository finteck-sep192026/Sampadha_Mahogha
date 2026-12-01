// Search and export for every list in the portal.
//
// Each table shown in the page gets a small bar above it: a search box that filters its rows as
// you type, and an Export button that downloads the rows now showing as a CSV file (opens in
// Excel). It works on whatever a page renders, so new lists get it without any code of their own.
// Tables that are part of a form being filled in (the leg entry grid) are left alone.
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

function tableToolsApply(bar, table) {
  const query = bar.querySelector('input').value.trim().toLowerCase(),
    rows = tableToolsRows(table);
  let shown = 0;
  for (const tr of rows) {
    const hide = query !== '' && !tr.textContent.toLowerCase().includes(query);
    if (tr.hidden !== hide) tr.hidden = hide;
    if (!hide) shown++;
  }
  const count = bar.querySelector('[data-table-count]'),
    text = query ? `${shown} of ${rows.length}` : `${rows.length} ${rows.length === 1 ? 'row' : 'rows'}`;
  if (count.textContent !== text) count.textContent = text;
  bar.querySelector('button').disabled = !shown;
}

function tableToolsExport(table) {
  const heads = [...table.querySelectorAll('thead th')].map(tableToolsCellText),
    rows = tableToolsRows(table)
      .filter((tr) => !tr.hidden)
      .map((tr) => [...tr.children].map(tableToolsCellText)),
    // A column that holds only buttons (Actions) has nothing to export.
    keep = heads.map((_, i) => rows.some((r) => r[i])),
    // A leading = + - or @ would run as a formula in a spreadsheet, so such a cell is quoted as text.
    cell = (v) => `"${(/^[=+\-@]/.test(v) ? "'" + v : v).replace(/"/g, '""')}"`,
    line = (cells) => cells.filter((_, i) => keep[i]).map((v) => cell(v || '')).join(','),
    csv = '﻿' + [line(heads), ...rows.map(line)].join('\r\n'),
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

function tableToolsScan() {
  const content = document.querySelector('#content');
  [...content.querySelectorAll('table.table')].forEach((table, index) => {
    if (table.closest('form') || !table.querySelector('thead')) return;
    const holder = table.closest('.table-wrap') || table;
    let bar = holder.previousElementSibling;
    if (!bar?.matches('.table-tools')) {
      if (!tableToolsRows(table).length) return; // nothing to search or export yet
      bar = document.createElement('div');
      bar.className = 'table-tools';
      bar.innerHTML =
        '<label class="table-tools-search"><span class="sr-only">Search this list</span><input type="search" placeholder="Search this list" autocomplete="off"></label><span data-table-count role="status"></span><button type="button" class="btn secondary">Export</button>';
      holder.before(bar);
      const key = state.page + ':' + index,
        input = bar.querySelector('input');
      input.value = tableToolsQueries.get(key) || '';
      input.addEventListener('input', () => {
        tableToolsQueries.set(key, input.value);
        tableToolsApply(bar, table);
      });
      bar.querySelector('button').addEventListener('click', () => tableToolsExport(table));
    }
    tableToolsApply(bar, table);
  });
}

// Pages redraw themselves by replacing HTML, so watch for it rather than hook each page.
let tableToolsQueued = false;
new MutationObserver(() => {
  if (tableToolsQueued) return;
  tableToolsQueued = true;
  requestAnimationFrame(() => {
    tableToolsQueued = false;
    tableToolsScan();
  });
}).observe(document.querySelector('#content'), { childList: true, subtree: true });
