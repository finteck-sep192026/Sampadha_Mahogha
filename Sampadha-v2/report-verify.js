// Verify signature, inside the portal: for clients (Reports), the Research Analyst and Admin, next
// to Download PDF on every signed report. It runs the same two checks as the public verify.html
// (verify-core.js) on the stored signed PDF: Sampadha's record of the file, and the Aadhaar eSign
// signature inside it up to CCA India.
function reportVerifyButton(report) {
  return report && report.esignStatus === 'Signed' && report.signedPdfPath
    ? ' <button type="button" class="btn secondary" data-verify-report="' +
        esc(report.id) +
        '">Verify signature</button>'
    : '';
}
function reportVerifyDialog() {
  let dialog = document.querySelector('dialog.vf-dialog');
  if (!dialog) {
    document.body.insertAdjacentHTML(
      'beforeend',
      '<dialog class="vf-dialog" aria-labelledby="vfDialogTitle"><div class="vf-dialog-head"><h2 id="vfDialogTitle">Signature check</h2><button type="button" class="btn secondary" data-verify-close>Close</button></div><div class="vf-dialog-body"></div></dialog>',
    );
    dialog = document.querySelector('dialog.vf-dialog');
  }
  return dialog;
}
async function reportVerifyOpen(id) {
  const pool = [
    ...(typeof researchReports !== 'undefined' ? researchReports : []),
    ...(state.ws?.reports || []),
  ];
  const report = pool.find((r) => r.id === id);
  if (!report?.signedPdfPath) return toast('This report has no signed PDF yet.');
  const dialog = reportVerifyDialog(),
    body = dialog.querySelector('.vf-dialog-body');
  dialog.querySelector('h2').textContent = 'Signature check · ' + report.ref;
  body.innerHTML = '<p class="muted">Checking the signed PDF of ' + esc(report.ref) + '…</p>';
  if (!dialog.open) dialog.showModal();
  try {
    const blob = await Api.downloadFile(report.signedPdfPath);
    const result = await SampadhaVerify.verifyBytes(new Uint8Array(await blob.arrayBuffer()));
    const link = 'verify.html?r=' + encodeURIComponent(report.ref);
    body.innerHTML =
      SampadhaVerify.render(result, report.ref) +
      '<p class="muted">Anyone holding this PDF can run the same check, without signing in, at <a href="' +
      link +
      '" target="_blank" rel="noopener">racrm.fintecindia.com/' +
      esc(link) +
      '</a>.</p>';
  } catch (error) {
    body.innerHTML =
      '<div class="vf-verdict vf-bad"><h2>Could not check</h2><p>' +
      esc(error.message) +
      '</p></div>';
  }
}

document.addEventListener('click', (event) => {
  const open = event.target.closest('[data-verify-report]');
  if (open) return reportVerifyOpen(open.dataset.verifyReport);
  if (event.target.closest('[data-verify-close]')) event.target.closest('dialog')?.close();
});
