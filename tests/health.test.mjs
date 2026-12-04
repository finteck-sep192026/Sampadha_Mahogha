// System health: each check must stay quiet when things are fine and speak when they are not.
import test from 'node:test';
import assert from 'node:assert/strict';
import { load } from './load.mjs';

const site = load('health.js');
// "Now" is 10:00 IST on 2 Dec 2026.
const NOW = Date.parse('2026-12-02T04:30:00Z');
const ago = (minutes) => new Date(NOW - minutes * 60e3).toISOString();
const check = (ws, key, now = NOW) =>
  JSON.parse(JSON.stringify(site.get('healthChecks')(ws, now))).find((c) => c.key === key);

test('with no data every check is OK', () => {
  const all = JSON.parse(JSON.stringify(site.get('healthChecks')({}, NOW)));
  assert.equal(all.length, 8);
  assert.ok(all.every((c) => c.state === 'ok'));
  assert.equal(site.get('healthWorst')(all), 'ok');
});

test('a failed email in the last week is a problem; an older one is not', () => {
  assert.equal(check({ mails: [{ status: 'Failed', sentAt: ago(60), subject: 'S', note: 'bounced' }] }, 'mail-failed').state, 'bad');
  assert.match(check({ mails: [{ status: 'Failed', sentAt: ago(60), subject: 'S', note: 'bounced' }] }, 'mail-failed').detail, /1 email failed.*bounced/);
  assert.equal(check({ mails: [{ status: 'Failed', sentAt: ago(8 * 1440), subject: 'S' }] }, 'mail-failed').state, 'ok');
});

test('a PDF replacement left open for more than 15 minutes is a problem', () => {
  const open = (minutes) => ({ reports: [{ ref: 'RPT-2', replacing: true, replacingSince: ago(minutes), createdAt: ago(9000) }] });
  assert.equal(check(open(5), 'replace').state, 'ok');
  assert.equal(check(open(20), 'replace').state, 'bad');
  assert.match(check(open(20), 'replace').detail, /1 report has a PDF replacement.*RPT-2/);
  assert.equal(check({ reports: [{ ...open(20).reports[0], voided: true }] }, 'replace').state, 'ok');
});

test('an email queued for 3 minutes is normal, for 11 minutes is stuck', () => {
  assert.equal(check({ mails: [{ status: 'Queued', sentAt: ago(3) }] }, 'mail-stuck').state, 'ok');
  assert.equal(check({ mails: [{ status: 'Queued', sentAt: ago(11) }] }, 'mail-stuck').state, 'bad');
  assert.equal(check({ mails: [{ status: 'Sending', sentAt: ago(30) }] }, 'mail-stuck').state, 'bad');
  assert.equal(check({ mails: [{ status: 'Sent', sentAt: ago(30) }, { status: 'Expired', sentAt: ago(30) }] }, 'mail-stuck').state, 'ok');
});

test('a subscription past its end date and still Active means the hourly job stopped', () => {
  const late = { subscriptions: [{ status: 'Active', ends_on: '2026-12-01' }] };
  assert.equal(check(late, 'subs-job').state, 'bad');
  // Ending today, already expired, or with no end date: all fine.
  assert.equal(check({ subscriptions: [{ status: 'Active', ends_on: '2026-12-02' }] }, 'subs-job').state, 'ok');
  assert.equal(check({ subscriptions: [{ status: 'Expired', ends_on: '2026-12-01' }] }, 'subs-job').state, 'ok');
  assert.equal(check({ subscriptions: [{ status: 'Active', ends_on: null }] }, 'subs-job').state, 'ok');
});

test('the job is given until 02:00 IST on the next day before it is called late', () => {
  const late = { subscriptions: [{ status: 'Active', ends_on: '2026-12-01' }] };
  assert.equal(check(late, 'subs-job', Date.parse('2026-12-01T19:00:00Z')).state, 'ok'); // 00:30 IST, 2 Dec
  assert.equal(check(late, 'subs-job', Date.parse('2026-12-01T20:45:00Z')).state, 'bad'); // 02:15 IST, 2 Dec
});

test('PaRRVA: a failed filing is a warning, a stuck one a problem, a withdrawn report is ignored', () => {
  const report = (changes) => ({ voided: false, parrvaStatus: 'Not sent', esignStatus: 'Unsigned', createdAt: ago(600), ...changes });
  assert.equal(check({ reports: [report({ parrvaStatus: 'Failed' })] }, 'parrva').state, 'warn');
  assert.equal(check({ reports: [report({ parrvaStatus: 'Submitting' })] }, 'parrva').state, 'bad');
  assert.equal(check({ reports: [report({ parrvaStatus: 'Submitting', createdAt: ago(5) })] }, 'parrva').state, 'ok');
  assert.equal(check({ reports: [report({ parrvaStatus: 'Failed', voided: true })] }, 'parrva').state, 'ok');
  assert.equal(check({ reports: [report({ parrvaStatus: 'Failed', createdAt: ago(40 * 1440) })] }, 'parrva').state, 'ok');
  // A filing that may have reached NSE needs an Admin, however old the report is.
  const unknown = check({ reports: [report({ ref: 'RPT-1', parrvaStatus: 'Failed', parrvaUnknown: true, createdAt: ago(40 * 1440) })] }, 'parrva');
  assert.equal(unknown.state, 'bad');
  assert.match(unknown.detail, /1 filing may or may not have reached NSE \(RPT-1\)/);
});

test('a signature requested over a day ago is a warning', () => {
  const r = (minutes) => ({ voided: false, esignStatus: 'Requested', parrvaStatus: 'Not sent', createdAt: ago(minutes) });
  assert.equal(check({ reports: [r(120)] }, 'esign').state, 'ok');
  assert.equal(check({ reports: [r(1500)] }, 'esign').state, 'warn');
});

test('consent without Gmail connected names the clients', () => {
  const found = check({ compliance: [{ is_active: true, login_id: 'CL-1001', broker_email_status: 'Gmail not connected' }, { is_active: true, login_id: 'CL-1002', broker_email_status: 'Active' }] }, 'gmail');
  assert.equal(found.state, 'warn');
  assert.match(found.detail, /1 client has consented.*CL-1001/);
});

test('a KYC document waiting over two days is a warning', () => {
  assert.equal(check({ kycDocuments: [{ status: 'Submitted', uploaded_at: ago(1440) }] }, 'kyc').state, 'ok');
  assert.equal(check({ kycDocuments: [{ status: 'Submitted', uploaded_at: ago(3 * 1440) }] }, 'kyc').state, 'warn');
  assert.equal(check({ kycDocuments: [{ status: 'Rejected', uploaded_at: ago(9 * 1440) }] }, 'kyc').state, 'ok');
});

test('the worst state wins', () => {
  const worst = site.get('healthWorst');
  assert.equal(worst([{ state: 'ok' }, { state: 'warn' }]), 'warn');
  assert.equal(worst([{ state: 'warn' }, { state: 'bad' }, { state: 'ok' }]), 'bad');
});
