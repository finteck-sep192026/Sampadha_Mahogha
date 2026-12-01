// Track record: what each Multi call that reached a client has made or lost, and the hit rate.
//
// It is worked out from what the portal already holds: each leg's entry price and the exits
// recorded on it in Positions. The rules, so the figures can be explained to anyone who asks:
// * A call is one strategy: the legs of a report that share an AdviceName. Only calls sent to at
//   least one client count. A withdrawn report is left out and counted separately.
// * Entry is the leg's entry price; where a range was given (120-125), its midpoint.
// * Profit on an exit = (exit price - entry) x quantity closed for a BUY leg, the reverse for a
//   SELL leg. Quantity is the recommended lots x lot size: the model position, not any client's.
// * A call is closed when every leg is fully closed. Its result is the sum over its legs; it is a
//   hit when that sum is above zero. Hit rate = hits / closed calls that could be measured.
// * A leg with no entry price cannot be measured, so neither can its call.
// No charges, taxes or slippage are included. For Admin and analysts only: it is not shown to
// clients, since performance shown to clients has to be the figure CARE PaRRVA verifies.
const trackEntry = (leg) => {
  const start = leg.entryPriceStart === '' || leg.entryPriceStart == null ? null : Number(leg.entryPriceStart),
    end = leg.entryPriceEnd === '' || leg.entryPriceEnd == null ? null : Number(leg.entryPriceEnd);
  if (start == null && end == null) return null;
  return start == null ? end : end == null ? start : (start + end) / 2;
};
const trackRound = (n) => Math.round(n * 100) / 100;

// reports (as Api maps them) → one row per call, newest first.
function trackRecordCalls(reports) {
  const calls = [];
  for (const r of reports || []) {
    if (r.segment !== 'Multi' || r.voided || !(r.recipients || []).length || !r.sentAt) continue;
    const groups = new Map();
    for (const leg of r.rows || []) {
      const name = leg.adviceName || r.title || r.ref;
      groups.set(name, [...(groups.get(name) || []), leg]);
    }
    for (const [name, legs] of groups) {
      let realised = 0,
        measurable = true,
        exits = 0,
        lastExit = 0;
      for (const leg of legs) {
        const entry = trackEntry(leg),
          sign = leg.side === 'SELL' ? -1 : 1;
        if (entry == null) measurable = false;
        for (const exit of leg.exits || []) {
          exits++;
          lastExit = Math.max(lastExit, exit.recordedAt || 0);
          if (entry != null) realised += (Number(exit.price) - entry) * Number(exit.quantity) * sign;
        }
      }
      const closed = legs.every((l) => Number(l.remainingLots) === 0 || l.status === 'Closed');
      calls.push({
        ref: r.ref,
        reportId: r.id,
        name,
        strategy: legs[0].strategyName || '',
        product: legs[0].product || '',
        symbol: [...new Set(legs.map((l) => l.symbol))].join(', '),
        legs: legs.length,
        sentAt: r.sentAt,
        authorId: r.authorId,
        state: closed ? 'Closed' : exits ? 'Partly closed' : 'Open',
        measurable,
        realised: measurable ? trackRound(realised) : null,
        closedAt: closed && lastExit ? new Date(lastExit).toISOString() : null,
      });
    }
  }
  return calls.sort((a, b) => String(b.sentAt).localeCompare(String(a.sentAt)));
}

function trackRecordSummary(calls) {
  const closed = calls.filter((c) => c.state === 'Closed' && c.measurable),
    hits = closed.filter((c) => c.realised > 0),
    misses = closed.filter((c) => c.realised < 0),
    sum = (list) => trackRound(list.reduce((total, c) => total + c.realised, 0));
  return {
    calls: calls.length,
    open: calls.filter((c) => c.state !== 'Closed').length,
    closed: calls.filter((c) => c.state === 'Closed').length,
    measured: closed.length,
    unmeasured: calls.filter((c) => !c.measurable).length,
    hits: hits.length,
    misses: misses.length,
    flat: closed.length - hits.length - misses.length,
    hitRate: closed.length ? Math.round((hits.length / closed.length) * 1000) / 10 : null,
    realised: sum(calls.filter((c) => c.measurable)),
    averageHit: hits.length ? trackRound(sum(hits) / hits.length) : null,
    averageMiss: misses.length ? trackRound(sum(misses) / misses.length) : null,
  };
}

// ───────────── the page ─────────────
const trackFilter = { period: 'fy', product: '' };
const trackIstDate = (iso) => new Date(Date.parse(iso) + 5.5 * 3600e3).toISOString().slice(0, 10);
function trackPeriodStart(period) {
  const today = trackIstDate(new Date().toISOString());
  if (period === 'all') return '';
  if (period === 'fy') {
    const [y, m] = today.split('-').map(Number);
    return `${m < 4 ? y - 1 : y}-04-01`;
  }
  return trackIstDate(new Date(Date.now() - Number(period) * 86400e3).toISOString());
}
const trackMoney = (n) =>
  n == null
    ? '—'
    : `<span class="track-${n > 0 ? 'gain' : n < 0 ? 'loss' : 'flat'}">${n > 0 ? '+' : n < 0 ? '−' : ''}${Api.fmt.rupee(Math.abs(n), 2)}</span>`;

function trackRecordPage() {
  const reports = state.ws?.reports || [],
    all = trackRecordCalls(reports),
    products = [...new Set(all.map((c) => c.product).filter(Boolean))].sort(),
    from = trackPeriodStart(trackFilter.period),
    calls = all.filter(
      (c) =>
        (!from || trackIstDate(c.sentAt) >= from) &&
        (!trackFilter.product || c.product === trackFilter.product),
    ),
    s = trackRecordSummary(calls),
    withdrawn = reports.filter((r) => r.segment === 'Multi' && r.voided && (r.recipients || []).length).length,
    option = (value, label, current) =>
      `<option value="${esc(value)}"${value === current ? ' selected' : ''}>${esc(label)}</option>`;
  return `<article class="card panel"><div class="panel-head"><div><h3>Track record</h3><p>Multi calls that reached a client, with the result of the exits recorded in Positions.</p></div></div><div class="form-grid three track-filters"><label class="field">Period<select data-track-filter="period">${[
    ['fy', 'This financial year'],
    ['30', 'Last 30 days'],
    ['90', 'Last 90 days'],
    ['all', 'All time'],
  ]
    .map(([v, l]) => option(v, l, trackFilter.period))
    .join('')}</select></label><label class="field">Product<select data-track-filter="product">${option('', 'All products', trackFilter.product)}${products.map((p) => option(p, p, trackFilter.product)).join('')}</select></label></div></article>${statCards([
    ['Hit rate', s.hitRate == null ? '—' : s.hitRate + '%', s.measured ? `${s.hits} of ${s.measured} closed calls made money` : 'No closed call yet'],
    ['Realised result', s.realised > 0 ? '+' + Api.fmt.rupee(s.realised, 2) : s.realised < 0 ? '−' + Api.fmt.rupee(-s.realised, 2) : Api.fmt.rupee(0, 2), 'On the recommended lots, before charges'],
    ['Calls sent', s.calls, `${s.closed} closed · ${s.open} open`],
    ['Average hit and miss', s.averageHit == null && s.averageMiss == null ? '—' : `${s.averageHit == null ? '—' : '+' + Api.fmt.rupee(s.averageHit)} / ${s.averageMiss == null ? '—' : '−' + Api.fmt.rupee(-s.averageMiss)}`, 'Per closed call'],
  ])}<article class="card panel" style="margin-top:17px"><div class="panel-head"><div><h3>Calls</h3><p>Newest first. An open or partly closed call shows the result of the lots closed so far.</p></div></div><div class="table-wrap"><table class="table"><thead><tr><th>Sent</th><th>Report</th><th>Call</th><th>Product</th><th>Legs</th><th>Status</th><th class="num">Realised result</th></tr></thead><tbody>${
    calls
      .map(
        (c) =>
          `<tr><td>${Api.fmt.dateOnly(trackIstDate(c.sentAt))}</td><td class="stamp">${esc(c.ref)}</td><td><b>${esc(c.name)}</b><small>${esc([c.strategy, c.symbol].filter(Boolean).join(' · '))}</small></td><td>${esc(c.product || '—')}</td><td>${c.legs}</td><td><span class="status ${c.state === 'Closed' ? (c.realised > 0 ? 'green' : c.realised < 0 ? 'red' : 'gray') : 'gold'}">${c.state === 'Closed' && c.measurable ? (c.realised > 0 ? 'Hit' : c.realised < 0 ? 'Miss' : 'Flat') : esc(c.state)}</span>${c.closedAt ? `<small>Closed ${Api.fmt.dateOnly(trackIstDate(c.closedAt))}</small>` : ''}</td><td class="num">${!c.measurable ? '<small>No entry price</small>' : c.state === 'Open' ? '—' : trackMoney(c.realised)}</td></tr>`,
      )
      .join('') || '<tr><td colspan="7" class="empty">No call was sent to a client in this period.</td></tr>'
  }</tbody></table></div><p class="track-notes">${[
    s.unmeasured ? `${s.unmeasured} ${s.unmeasured === 1 ? 'call has' : 'calls have'} a leg with no entry price and cannot be measured.` : '',
    withdrawn ? `${withdrawn} withdrawn ${withdrawn === 1 ? 'report is' : 'reports are'} left out.` : '',
    'Entry is the entry price, or the midpoint of an entry range. Results are for the recommended lots and leave out brokerage, taxes and slippage. This page is for internal use: do not quote it to clients as performance.',
  ]
    .filter(Boolean)
    .join(' ')}</p></article>`;
}

if (typeof pages === 'object') {
  pages.trackRecord = trackRecordPage;
  titles.trackRecord = 'Track record';
  NAV_GROUP_OF.trackRecord = 'Research';
  if (typeof NAV_ICONS === 'object') NAV_ICONS.trackRecord = 'chart';
  for (const role of ['ra', 'admin']) nav[role].push(['trackRecord', '↗', 'Track record']);
  document.querySelector('#content').addEventListener('change', (event) => {
    const select = event.target.closest('[data-track-filter]');
    if (!select) return;
    trackFilter[select.dataset.trackFilter] = select.value;
    show('trackRecord');
  });
}
