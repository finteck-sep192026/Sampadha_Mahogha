// Verify a report, inside the portal, for every role (client, Research Analyst, Sales, Admin).
// Anyone signed in can choose a report PDF they hold, downloaded today or months ago, and see
// whether it is genuine: Sampadha's record of the file and the Aadhaar eSign signature inside
// it, up to CCA India (verify-core.js, the same checks as the public verify.html). The file is
// checked in the browser and never uploaded.
const REPORT_VERIFY_MAX_BYTES = 25 * 1024 * 1024;

function reportVerifyPage() {
  const intro =
    state.role === 'client'
      ? 'Choose a report PDF you received from Sampadha, whenever you downloaded it. You will see whether it is genuine and unchanged, who signed it and when.'
      : 'Choose any Sampadha report PDF, for example one a client or auditor sends back months later. You will see whether it is genuine and unchanged, who signed it and when.';
  return `<article class="card panel vf-page"><div class="panel-head"><div><p class="overline">Report check</p><h3>Verify a report</h3><p>${intro}</p></div></div>
<label class="vf-drop" id="pvDrop"><input type="file" id="pvFile" accept=".pdf,application/pdf"><strong>Choose the report PDF</strong><small>or drop it here · the file stays on this device</small></label>
<div id="pvResult" role="status" aria-live="polite"></div>
<p class="muted vf-public">Without signing in, anyone can do the same at <a href="verify.html" target="_blank" rel="noopener">racrm.fintecindia.com/verify.html</a>, the address printed at the bottom of every signed report.</p></article>`;
}

async function reportVerifyFile(file) {
  const out = document.querySelector('#pvResult');
  if (!file || !out) return;
  if (!/\.pdf$/i.test(file.name) && file.type !== 'application/pdf') {
    out.innerHTML =
      '<div class="vf-verdict vf-bad"><h2>Choose a PDF file</h2><p>Reports are PDF files.</p></div>';
    return;
  }
  if (file.size > REPORT_VERIFY_MAX_BYTES) {
    out.innerHTML =
      '<div class="vf-verdict vf-bad"><h2>File too large</h2><p>Reports are smaller than 25 MB.</p></div>';
    return;
  }
  out.innerHTML = '<p class="muted">Checking ' + esc(file.name) + '…</p>';
  try {
    const result = await SampadhaVerify.verifyBytes(new Uint8Array(await file.arrayBuffer()));
    if (document.querySelector('#pvResult') === out) out.innerHTML = SampadhaVerify.render(result);
  } catch (error) {
    out.innerHTML =
      '<div class="vf-verdict vf-bad"><h2>Could not check</h2><p>' +
      esc(error.message) +
      '</p></div>';
  }
}

if (typeof pages === 'object') {
  pages.verifyReport = reportVerifyPage;
  titles.verifyReport = 'Verify a report';
  NAV_GROUP_OF.verifyReport = 'Research';
  if (typeof NAV_ICONS === 'object') NAV_ICONS.verifyReport = 'fileCheck';
  const entry = ['verifyReport', '✓', 'Verify a report'];
  // Clients: right after Reports. Everyone else: at the end of their menu (before Help).
  const afterReports = nav.client.findIndex((x) => x[0] === 'receivedReports');
  nav.client.splice(afterReports >= 0 ? afterReports + 1 : nav.client.length, 0, entry);
  for (const role of ['ra', 'sales', 'admin']) nav[role].push(entry);

  const content = document.querySelector('#content');
  content.addEventListener('change', (event) => {
    if (event.target.id === 'pvFile') reportVerifyFile(event.target.files[0]);
  });
  ['dragenter', 'dragover'].forEach((type) =>
    content.addEventListener(type, (event) => {
      const drop = event.target.closest?.('#pvDrop');
      if (!drop) return;
      event.preventDefault();
      drop.classList.add('over');
    }),
  );
  ['dragleave', 'drop'].forEach((type) =>
    content.addEventListener(type, (event) =>
      event.target.closest?.('#pvDrop')?.classList.remove('over'),
    ),
  );
  content.addEventListener('drop', (event) => {
    if (!event.target.closest?.('#pvDrop')) return;
    event.preventDefault();
    reportVerifyFile(event.dataTransfer.files[0]);
  });
}
