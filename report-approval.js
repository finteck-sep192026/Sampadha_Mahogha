// Second-person approval: when it is switched on, a report reaches clients only after an Admin
// other than its author has approved it. The database enforces it (migration 20261201000000);
// this file is its screens: the "Needs approval" note and Approve button in the report lists, the
// stop before the send summary, and the on/off switch under Users & access.
const approvalOn = () => state.ws?.approvalRequired === true;
const approvalMissing = (r) => approvalOn() && !r.approved && !r.voided;
// A replaced PDF that clients cannot open, and have not been told about, until an Admin approves.
const approvalHeld = (r) => approvalOn() && r.replacementUntold === true && !r.voided;
const approvalCanApprove = (r) =>
  state.role === 'admin' &&
  approvalMissing(r) &&
  r.authorId !== state.user?.uid &&
  !(r.pdfVersion > 1 && r.replacedBy === state.user?.uid);

// The file the approver reads is the stored one. A report that is not signed, sent or uploaded
// has no stored PDF yet, so it is made here from the report's own data and stored first. The
// last-changed time is read before and after the download: equal means the file read is the
// file at that time, and the database refuses the approval if it has changed since.
async function approvalPreparePdf(r) {
  const signed = r.esignStatus === 'Signed',
    cash = r.segment === 'Cash',
    stored = signed || r.recipients.length > 0 || (cash && cashHasStoredPdf(r));
  if (!stored)
    await Api.uploadPreviewPdf(r.id, cash
        ? await cashCreatePdfBlob({ ...r, product: r.cashProduct, rows: r.cashRows })
        : await createResearchPdfBlob(r));
  const stamp = await Api.reportPdfStamp(r.id);
  if (!stamp) throw new Error('This report has no stored PDF to approve.');
  const blob = await Api.downloadFile(signed ? r.signedPdfPath : r.id + '/preview.pdf');
  if ((await Api.reportPdfStamp(r.id)) !== stamp)
    throw new Error('The PDF changed while it was being opened. Press Approve again.');
  return { stamp, blob };
}

function approvalNote(r) {
  if (r.approved)
    return `<small class="report-approval"><span class="status green">Approved</span> by ${esc(r.approvedBy || 'an Admin')} · ${esc(r.approvedAt)}</small>`;
  if (!approvalMissing(r)) return '';
  if (approvalHeld(r))
    return '<small class="report-approval"><span class="status gold">New PDF needs approval</span> Clients cannot open it and have not been told, until an Admin who did not write or replace it approves.</small>';
  // Sent before approval was switched on: it only matters if it is sent to more clients.
  if (r.recipients.length)
    return '<small class="report-approval">Sent before approval was required; it needs approval only to be sent to more clients.</small>';
  return `<small class="report-approval"><span class="status gold">Needs approval</span> ${
    state.role === 'admin' && r.authorId === state.user?.uid
      ? 'by another Admin: you created it'
      : state.role === 'admin'
        ? 'before it can be sent'
        : 'by an Admin before it can be sent'
  }</small>`;
}
const approvalButton = (r) =>
  approvalCanApprove(r)
    ? ` <button type="button" class="btn primary" data-report-approve="${esc(r.id)}">Approve</button>`
    : '';

// A yes/no question in the portal's own dialog. Resolves true only on the confirm button.
// With `pdf` (a file), the dialog offers to open it, and confirming is possible only after that.
function approvalAsk({ title, points, confirm, danger, pdf }) {
  return new Promise((resolve) => {
    const dialog = document.createElement('dialog');
    dialog.className = 'send-summary';
    dialog.setAttribute('aria-labelledby', 'approvalAskTitle');
    dialog.innerHTML = `<form method="dialog"><h3 id="approvalAskTitle">${esc(title)}</h3><ul class="send-summary-warnings">${points.map((p) => `<li>${esc(p)}</li>`).join('')}</ul><div class="actions"><button type="button" class="btn secondary" data-ask-no autofocus>Go back</button>${pdf ? '<button type="button" class="btn secondary" data-ask-pdf>Open the PDF</button>' : ''}${confirm ? `<button type="button" class="btn ${danger ? 'danger' : 'primary'}" data-ask-yes>${esc(confirm)}</button>` : ''}</div></form>`;
    document.body.append(dialog);
    let answer = false;
    dialog.addEventListener('close', () => {
      dialog.remove();
      resolve(answer);
    });
    dialog.querySelector('[data-ask-no]').onclick = () => dialog.close();
    const yes = dialog.querySelector('[data-ask-yes]');
    if (yes)
      yes.onclick = () => {
        answer = true;
        dialog.close();
      };
    const open = dialog.querySelector('[data-ask-pdf]');
    if (open) {
      if (yes) yes.disabled = true;
      open.onclick = () => {
        const url = URL.createObjectURL(pdf);
        window.open(url, '_blank', 'noopener');
        setTimeout(() => URL.revokeObjectURL(url), 60000);
        if (yes) yes.disabled = false;
      };
    }
    dialog.showModal();
  });
}

// The lists already ask report-withdraw.js for a note and a button per report; approval rides along.
if (typeof reportWithdrawNote === 'function') {
  const note = reportWithdrawNote,
    button = reportWithdrawButton;
  window.reportWithdrawNote = (r) => approvalNote(r) + note(r);
  window.reportWithdrawButton = (r) => approvalButton(r) + button(r);
}

// Sending to clients stops here, before the summary, if the report is not approved. A plan that
// only files with CARE PaRRVA (no clients) is not a delivery and goes on.
for (const name of ['researchSendSummary', 'cashSendSummary']) {
  const original = window[name];
  if (typeof original !== 'function') continue;
  window[name] = async (r, plan, ...rest) => {
    if (approvalMissing(r) && (plan?.ids || []).length) {
      await approvalAsk({
        title: `${r.ref} needs approval first`,
        points: [
          'Second-person approval is on: an Admin other than the person who created this report has to approve it before it is sent to clients.',
          state.role === 'admin' && r.authorId !== state.user?.uid
            ? 'You can approve it: use the Approve button beside the report in the list.'
            : 'Ask another Admin to open the report list and press Approve.',
          'Signing and filing with CARE PaRRVA do not need approval.',
        ],
      });
      return false;
    }
    return original(r, plan, ...rest);
  };
}

document.addEventListener('click', async (event) => {
  const approve = event.target.closest('[data-report-approve]');
  if (approve) {
    const r = (state.ws?.reports || []).find((x) => x.id === approve.dataset.reportApprove);
    if (!r) return;
    const clients = r.recipients.length;
    let prepared;
    approve.disabled = true;
    try {
      prepared = await approvalPreparePdf(r);
    } catch (error) {
      toast(error.message);
      return;
    } finally {
      approve.disabled = false;
    }
    if (
      !(await approvalAsk({
        title: `Approve ${r.ref} for sending?`,
        pdf: prepared.blob,
        points: [
          `Report: ${r.title}. Open the PDF and read it: Approve is available once you have opened it.`,
          'This exact file is what you approve. It cannot be changed afterwards, and it is the file that is signed and sent.',
          'Your login and the time are recorded on the report and in the audit trail.',
          'After this the author can send it to clients without asking again. If the PDF is replaced after sending, it needs approval again.',
          ...(approvalHeld(r)
            ? [`Its PDF was replaced. Approving lets ${clients === 1 ? 'the 1 client' : 'the ' + clients + ' clients'} who received it open the new PDF, and emails them that it changed.`]
            : clients
              ? [`It has already been sent to ${clients === 1 ? '1 client' : clients + ' clients'}, before approval was switched on.`]
              : []),
        ],
        confirm: 'Approve',
      }))
    )
      return;
    approve.disabled = true;
    try {
      const done = await Api.approveReport(r.id, r.pdfVersion, prepared.stamp);
      await refreshWorkspace();
      show(state.page);
      toast(
        `${done.report_ref} approved.` +
          (done.clients_told ? ` ${done.clients_told === 1 ? '1 client was' : done.clients_told + ' clients were'} told about the new PDF.` : ''),
      );
    } catch (error) {
      approve.disabled = false;
      toast(error.message);
    }
    return;
  }
  const toggle = event.target.closest('[data-approval-switch]');
  if (!toggle) return;
  const on = toggle.dataset.approvalSwitch === 'on',
    message = document.querySelector('#approvalSwitchMessage'),
    held = (state.ws?.reports || []).filter(approvalHeld).length;
  if (
    !(await approvalAsk(
      on
        ? {
            title: 'Require approval before a report is sent?',
            points: [
              'From now on a report can be sent to clients only after an Admin other than its author has approved it.',
              'Reports not yet sent will show "Needs approval". Reports already sent are not affected, unless they are sent to more clients.',
              'One person with two Admin logins can still approve their own work: give each person one login.',
            ],
            confirm: 'Switch on',
          }
        : {
            title: 'Stop requiring approval?',
            points: [
              'Whoever creates a report will be able to send it alone again.',
              ...(held
                ? [`${held} replaced ${held === 1 ? 'PDF is' : 'PDFs are'} waiting for approval. Switching off releases ${held === 1 ? 'it' : 'them'} unapproved: clients will be able to open ${held === 1 ? 'it' : 'them'} and will be emailed.`]
                : []),
              'The change is recorded in the audit trail.',
            ],
            confirm: 'Switch off',
            danger: true,
          },
    ))
  )
    return;
  toggle.disabled = true;
  try {
    await Api.setApprovalRequired(on);
    await refreshWorkspace();
    show('users');
    const after = document.querySelector('#approvalSwitchMessage');
    if (after) after.textContent = on ? 'Approval is now required before a report is sent.' : 'Approval is no longer required.';
  } catch (error) {
    toggle.disabled = false;
    if (message) message.textContent = error.message;
  }
});

// The switch, for Admin, at the foot of Users & access.
if (typeof pages === 'object' && typeof pages.users === 'function') {
  const users = pages.users;
  pages.users = () => {
    if (state.role !== 'admin') return users();
    const on = approvalOn(),
      waiting = (state.ws?.reports || []).filter((r) => approvalMissing(r) && !r.recipients.length).length,
      held = (state.ws?.reports || []).filter(approvalHeld).length;
    return (
      users() +
      `<article class="card panel" style="margin-top:17px"><div class="panel-head"><div><h3>Second-person approval</h3><p>${on ? 'On: a report is sent to clients only after an Admin other than its author has approved it.' : 'Off: whoever creates a report can send it alone.'}</p></div><span class="status ${on ? 'green' : 'gray'}">${on ? 'On' : 'Off'}</span></div>${on && waiting ? `<p class="track-notes">${waiting} unsent ${waiting === 1 ? 'report is' : 'reports are'} waiting for approval, in the Multi Segment and Cash Segment lists.</p>` : ''}${held ? `<p class="track-notes">${held} replaced ${held === 1 ? 'PDF is' : 'PDFs are'} waiting for approval: clients cannot open ${held === 1 ? 'it' : 'them'} until then.</p>` : ''}<div class="actions"><button type="button" class="btn ${on ? 'secondary' : 'primary'}" data-approval-switch="${on ? 'off' : 'on'}">${on ? 'Switch off' : 'Require approval'}</button></div><p id="approvalSwitchMessage" class="research-message" role="status"></p></article>`
    );
  };
}

if (typeof AUDIT_LABELS === 'object')
  Object.assign(AUDIT_LABELS, {
    'report.approved': 'Report approved for sending',
    'settings.second_approval': 'Second-person approval switched on or off',
  });
