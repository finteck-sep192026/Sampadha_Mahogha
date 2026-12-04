// Public report verification (verify.html). Anyone holding a signed report PDF can check it: the
// file's SHA-256 is computed here, in the browser, and only that fingerprint is sent to
// v2.verify_signed_report() (migration 20261204020000), which answers for an exact match only.
// No sign-in; the publishable key from config.js is all it uses.
const VERIFY_PRODUCTS = {
  TT: 'Telugu Titans',
  MGC: 'Mega Cap',
  LC: 'Large Cap',
  MC: 'Mid Cap',
  SC: 'Small Cap',
  MIC: 'Micro Cap',
}; // same as CASH_PRODUCTS in cash-segment.js
const VERIFY_MAX_BYTES = 25 * 1024 * 1024;

const verifyEsc = (v) =>
  String(v ?? '').replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c],
  );
const verifyWhen = (iso) =>
  iso
    ? new Date(iso).toLocaleString('en-IN', {
        timeZone: 'Asia/Kolkata',
        dateStyle: 'medium',
        timeStyle: 'short',
      }) + ' IST'
    : '';

async function verifyFingerprint(file) {
  const digest = await crypto.subtle.digest('SHA-256', await file.arrayBuffer());
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

async function verifyLookup(sha256) {
  const cfg = window.SAMPADHA_CONFIG;
  const res = await fetch(cfg.supabaseUrl + '/rest/v1/rpc/verify_signed_report', {
    method: 'POST',
    headers: {
      apikey: cfg.supabaseKey,
      'Content-Type': 'application/json',
      'Content-Profile': 'v2',
    },
    body: JSON.stringify({ p_sha256: sha256 }),
  });
  if (!res.ok)
    throw new Error('The check could not be completed (' + res.status + '). Try again shortly.');
  return res.json();
}

// The result for a match, as rows of the details list.
function verifyRows(r) {
  const product =
    r.segment === 'Cash'
      ? [VERIFY_PRODUCTS[r.product] || r.product, r.frequency].filter(Boolean).join(' · ')
      : 'Multi Segment';
  return [
    ['Report', r.reportRef],
    ['Product', product],
    ['Title', r.title],
    ['Signed on', verifyWhen(r.signedAt)],
    [r.signerFromCertificate ? 'Signed by (as on Aadhaar)' : 'Signed by', r.signer],
    ['Certificate issued by', r.issuer ? r.issuer + ' (licensed by CCA India)' : ''],
    ['Signed with', r.provider],
    ['NSDL transaction', r.nsdlTransaction],
    ['Issued by', r.firm],
    ['File fingerprint (SHA-256)', r.sha256 ? '<code>' + verifyEsc(r.sha256) + '</code>' : ''],
  ].filter(([, value]) => value);
}

function verifyShow(html) {
  document.querySelector('#result').innerHTML = html;
}

async function verifyFile(file) {
  if (!file) return;
  if (!/\.pdf$/i.test(file.name) && file.type !== 'application/pdf')
    return verifyShow(
      '<div class="verdict bad"><h2>Choose a PDF file</h2><p>Reports are PDF files.</p></div>',
    );
  if (file.size > VERIFY_MAX_BYTES)
    return verifyShow(
      '<div class="verdict bad"><h2>File too large</h2><p>Reports are smaller than 25 MB.</p></div>',
    );
  verifyShow('<p class="muted">Checking ' + verifyEsc(file.name) + '…</p>');
  try {
    const sha256 = await verifyFingerprint(file);
    const r = await verifyLookup(sha256);
    if (!r?.found)
      return verifyShow(
        '<div class="verdict bad"><h2>Not a match</h2><p>No signed Sampadha report matches this exact file. It may have been changed after signing (even re-saving or printing to PDF changes it), it may be an unsigned preview, or it may not be a Sampadha report.</p><p class="muted">Fingerprint checked: <code>' +
          verifyEsc(sha256) +
          '</code></p><p>Ask Sampadha for the signed copy: <a href="mailto:reach@sampadha.com">reach@sampadha.com</a>.</p></div>',
      );
    const notes = [];
    if (!r.latest)
      notes.push(
        'This is an earlier signed version: Sampadha later signed a replacement of this report.',
      );
    if (r.withdrawnAt)
      notes.push('Sampadha withdrew this report on ' + verifyWhen(r.withdrawnAt) + '.');
    verifyShow(
      '<div class="verdict ok"><h2>Genuine signed report</h2><p>This file is exactly the PDF Sampadha signed with Aadhaar eSign. Not a single byte has changed.</p><dl>' +
        verifyRows(r)
          .map(
            ([k, v]) =>
              '<dt>' +
              verifyEsc(k) +
              '</dt><dd>' +
              (k.startsWith('File') ? v : verifyEsc(v)) +
              '</dd>',
          )
          .join('') +
        '</dl>' +
        notes.map((n) => '<p class="note">' + verifyEsc(n) + '</p>').join('') +
        '</div>',
    );
  } catch (error) {
    verifyShow(
      '<div class="verdict bad"><h2>Could not check</h2><p>' +
        verifyEsc(error.message) +
        '</p></div>',
    );
  }
}

if (typeof document !== 'undefined' && document.querySelector('#file')) {
  const drop = document.querySelector('#drop'),
    input = document.querySelector('#file');
  input.addEventListener('change', () => verifyFile(input.files[0]));
  ['dragenter', 'dragover'].forEach((type) =>
    drop.addEventListener(type, (event) => {
      event.preventDefault();
      drop.classList.add('over');
    }),
  );
  ['dragleave', 'drop'].forEach((type) =>
    drop.addEventListener(type, () => drop.classList.remove('over')),
  );
  drop.addEventListener('drop', (event) => {
    event.preventDefault();
    verifyFile(event.dataTransfer.files[0]);
  });
}
