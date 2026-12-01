// KYC record: the documents behind a client's KYC status (migration 20261201010000).
//
// A client uploads their own documents and sees what was verified or rejected, with the reason.
// Admin sees every client's record, opens each file, and marks it Verified or Rejected; Admin can
// also upload a document a client handed over. Nothing is deleted or replaced: a rejected document
// stays on record and a new one is uploaded. The overall KYC status is still set on the
// Compliance page; this page shows what it rests on.
const KYC_KINDS = ['PAN card', 'Aadhaar (masked)', 'Address proof', 'Bank proof', 'Photograph', 'Signature', 'KRA or CKYC record', 'Other'];
// What a complete record needs before KYC is marked Verified. Change the list here if the firm's
// KYC policy asks for more.
const KYC_REQUIRED = ['PAN card', 'Address proof', 'Bank proof'];
const KYC_TONE = { Verified: 'green', Rejected: 'red', Submitted: 'gold' };
let kycOpenClient = null; // Admin: the client whose record is open (profile id)
let kycRejecting = null; // Admin: the document a rejection reason is being typed for

const kycDocs = (clientId) => (state.ws?.kycDocuments || []).filter((d) => d.client_id === clientId);
// For each required kind: 'Verified', 'Submitted' (waiting to be checked), 'Rejected' or 'Missing'.
function kycRequiredState(docs) {
  return KYC_REQUIRED.map((kind) => {
    const mine = docs.filter((d) => d.kind === kind);
    return [
      kind,
      mine.some((d) => d.status === 'Verified')
        ? 'Verified'
        : mine.some((d) => d.status === 'Submitted')
          ? 'Submitted'
          : mine.length
            ? 'Rejected'
            : 'Missing',
    ];
  });
}
const kycComplete = (docs) => kycRequiredState(docs).every(([, s]) => s === 'Verified');
const kycSize = (bytes) => (bytes >= 1048576 ? (bytes / 1048576).toFixed(1) + ' MB' : Math.max(1, Math.round(bytes / 1024)) + ' KB');

const kycChecklist = (docs) =>
  `<ul class="kyc-checklist">${kycRequiredState(docs)
    .map(
      ([kind, s]) =>
        `<li><span class="status ${s === 'Verified' ? 'green' : s === 'Submitted' ? 'gold' : s === 'Rejected' ? 'red' : 'gray'}">${s === 'Submitted' ? 'Waiting for check' : s === 'Rejected' ? 'Rejected: upload again' : esc(s)}</span> ${esc(kind)}</li>`,
    )
    .join('')}</ul>`;

function kycUploadForm(login) {
  return `<form class="kyc-upload" data-kyc-upload="${esc(login || '')}"><div class="form-grid three"><label class="field">Document *<select name="kind" required>${KYC_KINDS.map((k) => `<option>${esc(k)}</option>`).join('')}</select></label><label class="field">File (PDF, JPG or PNG, up to 10 MB) *<input name="file" type="file" required accept=".pdf,.jpg,.jpeg,.png,application/pdf,image/jpeg,image/png"></label><label class="field">Note<input name="note" maxlength="300" placeholder="For example: electricity bill, Oct 2026"></label></div><p class="kyc-hint">Aadhaar: upload only a masked copy, with the first eight digits hidden. Do not upload a full Aadhaar number.</p><div class="actions"><button class="btn primary">Upload document</button></div><p class="research-message" role="status"></p></form>`;
}

function kycTable(docs, admin) {
  return `<div class="table-wrap"><table class="table"><thead><tr><th>Document</th><th>File</th><th>Uploaded</th><th>Status</th><th>Actions</th></tr></thead><tbody>${
    docs
      .map((d) => {
        const mine = d.uploaded_by === state.user?.uid;
        return `<tr><td><b>${esc(d.kind)}</b>${d.note ? `<small>${esc(d.note)}</small>` : ''}</td><td>${esc(d.file_name)}<small>${kycSize(d.size_bytes)}</small></td><td>${Api.fmt.stamp(d.uploaded_at)}<small>by ${esc(d.uploaded_by_login)}</small></td><td><span class="status ${KYC_TONE[d.status]}">${d.status === 'Submitted' ? 'Waiting for check' : esc(d.status)}</span>${d.reviewed_at ? `<small>${esc(d.reviewed_by_login || '')} · ${Api.fmt.stamp(d.reviewed_at)}</small>` : ''}${d.review_note ? `<small>${esc(d.review_note)}</small>` : ''}</td><td><div class="compliance-actions"><button type="button" class="btn secondary" data-kyc-view="${esc(d.id)}">View</button>${
          admin
            ? (d.status !== 'Verified' && !mine ? `<button type="button" class="btn primary" data-kyc-review="${esc(d.id)}" data-status="Verified">Verify</button>` : '') +
              (d.status !== 'Rejected' ? `<button type="button" class="btn secondary" data-kyc-reject="${esc(d.id)}">Reject</button>` : '') +
              (d.status !== 'Verified' && mine ? '<small>You uploaded it: another Admin verifies it.</small>' : '')
            : ''
        }</div>${
          admin && kycRejecting === d.id
            ? `<form class="kyc-reject" data-kyc-reject-form="${esc(d.id)}"><label class="field">Reason, shown to the client *<input name="note" required minlength="5" maxlength="300" placeholder="For example: the photo is cut off at the edge"></label><div class="actions"><button class="btn danger">Reject document</button><button type="button" class="btn secondary" data-kyc-reject-close>Close</button></div><p class="research-message" role="status"></p></form>`
            : ''
        }</td></tr>`;
      })
      .join('') || '<tr><td colspan="5" class="empty">No document uploaded yet.</td></tr>'
  }</tbody></table></div>`;
}

function kycClientPage() {
  const docs = kycDocs(state.user.uid);
  return `<article class="card panel"><div class="panel-head"><div><h3>Your KYC documents</h3><p>Upload a clear copy of each document. Sampadha checks it and marks it verified, or tells you here why it was not accepted.</p></div></div>${kycChecklist(docs)}${kycUploadForm('')}</article><article class="card panel" style="margin-top:17px"><div class="panel-head"><div><h3>Uploaded documents</h3><p>Newest first. A document cannot be removed once uploaded; to correct one, upload a new copy.</p></div></div>${kycTable(docs, false)}</article>`;
}

function kycAdminPage() {
  const people = (state.ws?.directory || []).filter((p) => p.role === 'client'),
    open = people.find((p) => p.id === kycOpenClient),
    rows = people.map((p) => ({ p, docs: kycDocs(p.id) })),
    waiting = rows.reduce((n, r) => n + r.docs.filter((d) => d.status === 'Submitted').length, 0),
    complete = rows.filter((r) => kycComplete(r.docs)).length;
  return `${statCards([
    ['Documents waiting for a check', waiting, waiting ? 'Open the client to verify them' : 'Nothing waiting'],
    ['Complete records', `${complete} of ${rows.length}`, KYC_REQUIRED.join(', ') + ' verified'],
    ['Clients with no document', rows.filter((r) => !r.docs.length).length, 'Ask them to upload, or upload for them'],
  ])}${
    open
      ? `<article class="card panel" style="margin-top:17px"><div class="panel-head"><div><h3>${esc(open.full_name)} (${esc(open.login_id)})</h3><p>KYC status on the profile: ${esc(open.kyc_status || 'not set')}. It is changed on the Compliance page.</p></div><button type="button" class="btn secondary" data-kyc-close>Close</button></div>${kycChecklist(kycDocs(open.id))}${kycTable(kycDocs(open.id), true)}<h4 class="kyc-sub">Upload a document for this client</h4>${kycUploadForm(open.login_id)}</article>`
      : ''
  }<article class="card panel" style="margin-top:17px"><div class="panel-head"><div><h3>KYC records</h3><p>One row per client. A record is complete when ${esc(KYC_REQUIRED.join(', '))} are each verified.</p></div></div><div class="table-wrap"><table class="table"><thead><tr><th>Client</th><th>KYC status</th><th>Documents</th><th>Record</th><th>Actions</th></tr></thead><tbody>${
    rows
      .map(({ p, docs }) => {
        const count = (s) => docs.filter((d) => d.status === s).length,
          missing = kycRequiredState(docs).filter(([, s]) => s !== 'Verified').map(([k]) => k);
        return `<tr><td><b>${esc(p.full_name)}</b><small>${esc(p.login_id)}</small></td><td>${esc(p.kyc_status || '—')}</td><td>${docs.length ? `${count('Verified')} verified · ${count('Submitted')} waiting · ${count('Rejected')} rejected` : 'None'}</td><td><span class="status ${missing.length ? 'gold' : 'green'}">${missing.length ? 'Incomplete' : 'Complete'}</span>${missing.length ? `<small>Needs ${esc(missing.join(', '))}</small>` : ''}</td><td><button type="button" class="btn ${count('Submitted') ? 'primary' : 'secondary'}" data-kyc-open="${esc(p.id)}">Open</button></td></tr>`;
      })
      .join('') || '<tr><td colspan="5" class="empty">No clients yet.</td></tr>'
  }</tbody></table></div></article>`;
}

if (typeof pages === 'object') {
  pages.kyc = () => (state.role === 'client' ? kycClientPage() : kycAdminPage());
  titles.kyc = 'KYC documents';
  NAV_GROUP_OF.kyc = 'Clients';
  if (typeof NAV_ICONS === 'object') NAV_ICONS.kyc = 'fileCheck';
  nav.admin.push(['kyc', '▣', 'KYC records']);
  nav.client.splice(nav.client.findIndex((x) => x[0] === 'profile') + 1, 0, ['kyc', '▣', 'KYC documents']);

  const content = document.querySelector('#content');
  const reshow = async () => {
    await refreshWorkspace();
    show('kyc');
  };
  content.addEventListener('click', async (event) => {
    const hit = (selector) => event.target.closest(selector);
    let button;
    if ((button = hit('[data-kyc-open]'))) {
      kycOpenClient = button.dataset.kycOpen;
      kycRejecting = null;
      show('kyc');
      document.querySelector('[data-kyc-close]')?.closest('article').scrollIntoView({ block: 'start' });
    } else if (hit('[data-kyc-close]')) {
      kycOpenClient = kycRejecting = null;
      show('kyc');
    } else if ((button = hit('[data-kyc-reject]'))) {
      kycRejecting = button.dataset.kycReject;
      show('kyc');
      document.querySelector('.kyc-reject input')?.focus();
    } else if (hit('[data-kyc-reject-close]')) {
      kycRejecting = null;
      show('kyc');
    } else if ((button = hit('[data-kyc-review]'))) {
      button.disabled = true;
      try {
        const done = await Api.reviewKycDocument(button.dataset.kycReview, button.dataset.status);
        await reshow();
        toast(`${done.kind} for ${done.login_id} marked ${done.status.toLowerCase()}.`);
      } catch (error) {
        button.disabled = false;
        toast(error.message);
      }
    } else if ((button = hit('[data-kyc-view]'))) {
      const doc = (state.ws?.kycDocuments || []).find((d) => d.id === button.dataset.kycView);
      if (!doc) return;
      button.disabled = true;
      try {
        const url = URL.createObjectURL(await Api.downloadFile(doc.storage_path)),
          dialog = document.createElement('dialog'),
          image = !/\.pdf$/.test(doc.storage_path);
        dialog.className = 'send-summary invoice-sheet';
        dialog.setAttribute('aria-label', doc.kind + ': ' + doc.file_name);
        dialog.innerHTML = `${image ? `<img class="kyc-image" alt="${esc(doc.kind)}">` : `<iframe title="${esc(doc.kind)}"></iframe>`}<div class="actions"><button type="button" class="btn secondary" autofocus>Close</button></div>`;
        dialog.querySelector(image ? 'img' : 'iframe').src = url;
        dialog.querySelector('button').onclick = () => dialog.close();
        dialog.addEventListener('close', () => {
          URL.revokeObjectURL(url);
          dialog.remove();
        });
        document.body.append(dialog);
        dialog.showModal();
      } catch (error) {
        toast(error.message);
      }
      button.disabled = false;
    }
  });
  content.addEventListener('submit', async (event) => {
    const upload = event.target.closest('[data-kyc-upload]'),
      reject = event.target.closest('[data-kyc-reject-form]'),
      form = upload || reject;
    if (!form) return;
    event.preventDefault();
    const button = form.querySelector('button:not([type=button])'),
      message = form.querySelector('.research-message');
    button.disabled = true;
    message.textContent = upload ? 'Uploading…' : 'Saving…';
    try {
      if (upload) {
        const login = upload.dataset.kycUpload,
          client = login ? state.ws.directory.find((p) => p.login_id === login).id : state.user.uid,
          done = await Api.addKycDocument(client, login || null, form.elements.file.files[0], form.elements.kind.value, form.elements.note.value.trim());
        await reshow();
        toast(`${done.kind} uploaded${login ? ' for ' + done.login_id : ''}.`);
      } else {
        const done = await Api.reviewKycDocument(reject.dataset.kycRejectForm, 'Rejected', form.elements.note.value.trim());
        kycRejecting = null;
        await reshow();
        toast(`${done.kind} for ${done.login_id} rejected.`);
      }
    } catch (error) {
      message.textContent = error.message;
      button.disabled = false;
    }
  });
  if (typeof AUDIT_LABELS === 'object')
    Object.assign(AUDIT_LABELS, {
      'kyc.document_added': 'KYC document uploaded',
      'kyc.document_verified': 'KYC document verified',
      'kyc.document_rejected': 'KYC document rejected',
    });
}
