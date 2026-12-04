// Public report verification (verify.html). The file never leaves the reader's device:
// verify-core.js checks the signature inside it and looks up its SHA-256 in Sampadha's record.
// ?r=CASH-27238 (the link stamped on each report) says which report the reader expects.
const VERIFY_MAX_BYTES = 25 * 1024 * 1024;
const verifyExpected = (new URLSearchParams(location.search).get('r') || '')
  .toUpperCase()
  .replace(/[^A-Z0-9-]/g, '')
  .slice(0, 20);

function verifyShow(html) {
  document.querySelector('#result').innerHTML = html;
}
const verifyEsc = (v) =>
  String(v ?? '').replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c],
  );

async function verifyFile(file) {
  if (!file) return;
  if (!/\.pdf$/i.test(file.name) && file.type !== 'application/pdf')
    return verifyShow(
      '<div class="vf-verdict vf-bad"><h2>Choose a PDF file</h2><p>Reports are PDF files.</p></div>',
    );
  if (file.size > VERIFY_MAX_BYTES)
    return verifyShow(
      '<div class="vf-verdict vf-bad"><h2>File too large</h2><p>Reports are smaller than 25 MB.</p></div>',
    );
  verifyShow('<p class="muted">Checking ' + verifyEsc(file.name) + '…</p>');
  try {
    const result = await SampadhaVerify.verifyBytes(new Uint8Array(await file.arrayBuffer()));
    verifyShow(SampadhaVerify.render(result, verifyExpected));
  } catch (error) {
    verifyShow(
      '<div class="vf-verdict vf-bad"><h2>Could not check</h2><p>' +
        verifyEsc(error.message) +
        '</p></div>',
    );
  }
}

if (typeof document !== 'undefined' && document.querySelector('#file')) {
  if (verifyExpected)
    document.querySelector('#expected').textContent =
      'You are checking report ' + verifyExpected + '. Choose the PDF you received for it.';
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
