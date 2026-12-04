// System health: the things that fail quietly, in one place for Admin.
//
// Nobody is told when an email fails, when the hourly subscription job stops, or when the PaRRVA
// relay is down; each is only visible by going to look. This page looks for you. Every check is
// worked out from data the portal already loads, plus one call to the relay. A red or amber line
// here also shows as a notice at the top of the Admin overview.
const HEALTH_MINUTE = 60e3,
  HEALTH_DAY = 86400e3;
const healthIst = (ms) => new Date(ms + 5.5 * 3600e3).toISOString(); // IST wall clock as ISO text
const healthCount = (n, one, many) => (n === 1 ? '1 ' + one : n + ' ' + many);

// → [{ key, name, state: 'ok' | 'warn' | 'bad', detail, page }]  page: where to go and look
function healthChecks(ws, now) {
  const mails = ws.mails || [],
    age = (iso) => now - Date.parse(iso),
    recent = (iso, days) => iso && age(iso) <= days * HEALTH_DAY,
    checks = [];

  const failed = mails.filter((m) => m.status === 'Failed' && recent(m.sentAt, 7));
  checks.push({
    key: 'mail-failed',
    name: 'Emails that failed',
    state: failed.length ? 'bad' : 'ok',
    detail: failed.length
      ? `${healthCount(failed.length, 'email', 'emails')} failed in the last 7 days. Latest: “${failed[0].subject}”${failed[0].note ? ' (' + failed[0].note + ')' : ''}.`
      : 'None in the last 7 days.',
    page: 'emails',
  });

  // The mailer runs every minute, so anything still waiting after 10 minutes is stuck.
  const stuck = mails.filter(
    (m) => ['Queued', 'Sending'].includes(m.status) && m.sentAt && age(m.sentAt) > 10 * HEALTH_MINUTE,
  );
  checks.push({
    key: 'mail-stuck',
    name: 'Emails waiting to go',
    state: stuck.length ? 'bad' : 'ok',
    detail: stuck.length
      ? `${healthCount(stuck.length, 'email has', 'emails have')} been waiting more than 10 minutes. The mailer runs every minute, so it may have stopped.`
      : 'Nothing has been waiting more than 10 minutes.',
    page: 'emails',
  });

  // The subscription job runs at 35 past each hour and expires anything past its end date. A
  // subscription still Active after 02:00 IST on the day after it ended means the job did not run.
  const clock = healthIst(now),
    today = clock.slice(0, 10),
    late = (ws.subscriptions || []).filter(
      (s) => s.status === 'Active' && s.ends_on && s.ends_on < today && clock.slice(11, 16) >= '02:00',
    );
  checks.push({
    key: 'subs-job',
    name: 'Subscription expiry job',
    state: late.length ? 'bad' : 'ok',
    detail: late.length
      ? `${healthCount(late.length, 'subscription is', 'subscriptions are')} past the end date but still Active. The hourly job has not run; research is still blocked by date, but no “ended” email went out.`
      : 'No subscription is past its end date and still Active.',
    page: 'clientSubs',
  });

  const live = (ws.reports || []).filter((r) => !r.voided),
    parrvaUnknown = live.filter((r) => r.parrvaUnknown),
    parrvaFailed = live.filter((r) => r.parrvaStatus === 'Failed' && !r.parrvaUnknown && recent(r.createdAt, 30)),
    parrvaStuck = live.filter((r) => r.parrvaStatus === 'Submitting' && age(r.createdAt) > 15 * HEALTH_MINUTE);
  checks.push({
    key: 'parrva',
    name: 'CARE PaRRVA filings',
    state: parrvaStuck.length || parrvaUnknown.length ? 'bad' : parrvaFailed.length ? 'warn' : 'ok',
    detail: parrvaUnknown.length
      ? `${healthCount(parrvaUnknown.length, 'filing', 'filings')} may or may not have reached NSE (${parrvaUnknown.map((r) => r.ref).join(', ')}). Check CARE PaRRVA, then open the report and record what it shows.`
      : parrvaStuck.length
      ? `${healthCount(parrvaStuck.length, 'report is', 'reports are')} stuck in “Submitting”.`
      : parrvaFailed.length
        ? `${healthCount(parrvaFailed.length, 'report', 'reports')} created in the last 30 days failed to file. Open the report to see NSE’s message.`
        : 'No failed or stuck filing in the last 30 days.',
    page: 'researchOrders',
  });

  const signing = live.filter((r) => r.esignStatus === 'Requested' && age(r.createdAt) > HEALTH_DAY);
  checks.push({
    key: 'esign',
    name: 'eSign requests',
    state: signing.length ? 'warn' : 'ok',
    detail: signing.length
      ? `${healthCount(signing.length, 'report has', 'reports have')} had a signature requested for more than a day without being signed.`
      : 'No signature has been pending more than a day.',
    // Goes to the list the waiting report is in.
    page: signing.length && signing.every((r) => r.segment === 'Cash') ? 'cashSegment' : 'multiReports',
  });

  // A replacement left open: its clients cannot open the unsigned PDF until it is finished.
  const replacing = live.filter((r) => r.replacing && age(r.replacingSince || r.createdAt) > 15 * HEALTH_MINUTE);
  checks.push({
    key: 'replace',
    name: 'PDF replacements',
    state: replacing.length ? 'bad' : 'ok',
    detail: replacing.length
      ? `${healthCount(replacing.length, 'report has', 'reports have')} a PDF replacement that was started and not finished (${replacing.map((r) => r.ref).join(', ')}). It cannot be signed meanwhile, and if the new PDF was uploaded clients cannot open it. Open the report: replace the PDF again, or cancel the replacement.`
      : 'No PDF replacement has been left unfinished.',
    page: 'researchOrders',
  });

  const gmail = (ws.compliance || []).filter((c) => c.is_active && c.broker_email_status === 'Gmail not connected');
  checks.push({
    key: 'gmail',
    name: 'Broker auto-email',
    state: gmail.length ? 'warn' : 'ok',
    detail: gmail.length
      ? `${healthCount(gmail.length, 'client has', 'clients have')} consented but Gmail is not connected (${gmail.map((c) => c.login_id).join(', ')}): no order email goes to their broker.`
      : 'Every client who consented has Gmail connected.',
    page: 'brokerEmail',
  });

  const kyc = (ws.kycDocuments || []).filter((d) => d.status === 'Submitted' && age(d.uploaded_at) > 2 * HEALTH_DAY);
  checks.push({
    key: 'kyc',
    name: 'KYC documents to check',
    state: kyc.length ? 'warn' : 'ok',
    detail: kyc.length
      ? `${healthCount(kyc.length, 'document has', 'documents have')} been waiting more than two days for a check.`
      : 'No document has been waiting more than two days.',
    page: 'kyc',
  });
  return checks;
}
const healthWorst = (checks) =>
  checks.some((c) => c.state === 'bad') ? 'bad' : checks.some((c) => c.state === 'warn') ? 'warn' : 'ok';

// ───────────── the page ─────────────
const HEALTH_TONE = { ok: 'green', warn: 'gold', bad: 'red', wait: 'gray' };
const HEALTH_WORD = { ok: 'OK', warn: 'Check', bad: 'Problem', wait: 'Checking…' };
let healthRelay = null; // { state, detail } once the relay has answered
let healthLoadedAt = 0;

async function healthAskRelay() {
  const base = location.protocol === 'https:' ? location.origin : window.SAMPADHA_CONFIG.liveSiteUrl;
  try {
    const response = await fetch(base + '/relay/v1/health', { cache: 'no-store' }),
      body = await response.json().catch(() => ({}));
    healthRelay =
      response.ok && body.status === 'ok'
        ? { state: 'ok', detail: 'The relay that reaches NSE answered normally.' }
        : { state: 'bad', detail: `The relay answered with HTTP ${response.status}. Reports cannot be filed with CARE PaRRVA until it is back.` };
  } catch (error) {
    healthRelay = { state: 'bad', detail: 'The relay did not answer (' + error.message + '). Reports cannot be filed with CARE PaRRVA until it is back.' };
  }
  if (state.page === 'health') show('health');
}

function healthAll() {
  return [
    ...healthChecks(state.ws || {}, Date.now()),
    { key: 'relay', name: 'PaRRVA relay', page: '', ...(healthRelay || { state: 'wait', detail: 'Asking the relay…' }) },
  ];
}

function healthPage() {
  const checks = healthAll(),
    worst = healthWorst(checks);
  return `<article class="card panel"><div class="panel-head"><div><h3>System health</h3><p>${worst === 'ok' ? 'Nothing needs attention.' : worst === 'bad' ? 'Something has failed and needs attention.' : 'Something is worth a look.'} Checked from the data loaded ${healthLoadedAt ? 'at ' + Api.fmt.stamp(new Date(healthLoadedAt).toISOString()) : 'at sign-in'}.</p></div><button type="button" class="btn secondary" data-health-refresh>Check again</button></div><div class="table-wrap"><table class="table"><thead><tr><th>Check</th><th>Status</th><th>What it found</th><th>Actions</th></tr></thead><tbody>${checks
    .map(
      (c) =>
        `<tr><td><b>${esc(c.name)}</b></td><td><span class="status ${HEALTH_TONE[c.state]}">${HEALTH_WORD[c.state]}</span></td><td>${esc(c.detail)}</td><td>${c.page && c.state !== 'ok' ? `<button type="button" class="btn secondary" data-go="${esc(c.page)}">Open</button>` : ''}</td></tr>`,
    )
    .join('')}</tbody></table></div><p class="track-notes">Not checked here: whether an email reached the inbox or went to Spam, database backups, and the Hostinger site itself (use <code>npm run check:live</code> for that).</p></article>`;
}

if (typeof pages === 'object') {
  pages.health = healthPage;
  titles.health = 'System health';
  NAV_GROUP_OF.health = 'Administration';
  if (typeof NAV_ICONS === 'object') NAV_ICONS.health = 'shield';
  nav.admin.push(['health', '♥', 'System health']);

  // A line at the top of the Admin overview when something needs attention.
  const overview = pages.dashboard;
  pages.dashboard = () => {
    if (state.role !== 'admin') return overview();
    const problems = healthAll().filter((c) => c.state === 'bad' || c.state === 'warn'),
      bad = problems.some((c) => c.state === 'bad');
    return (
      (problems.length
        ? `<div class="notice subs-notice${bad ? ' ended' : ''} health-notice"><span>${bad ? 'Needs attention' : 'Worth a look'}: ${esc(problems.map((c) => c.name).join(', '))}.</span> <button type="button" class="btn secondary" data-go="health">Open System health</button></div>`
        : '') + overview()
    );
  };

  document.querySelector('#content').addEventListener('click', async (event) => {
    const button = event.target.closest('[data-health-refresh]');
    if (!button) return;
    button.disabled = true;
    healthRelay = null;
    try {
      await refreshWorkspace();
      healthLoadedAt = Date.now();
    } catch (error) {
      toast(error.message);
    }
    show('health');
    healthAskRelay();
  });

  // The relay is asked once, the first time an Admin opens the overview or this page.
  const healthShow = show;
  show = function (page) {
    healthShow(page);
    if (state.role === 'admin' && ['health', 'dashboard'].includes(page) && !healthRelay && !healthAskRelay.asked) {
      healthAskRelay.asked = true;
      healthLoadedAt ||= Date.now();
      healthAskRelay().then(() => {
        if (state.page === 'dashboard' && healthRelay.state !== 'ok') healthShow('dashboard');
      });
    }
  };
}
