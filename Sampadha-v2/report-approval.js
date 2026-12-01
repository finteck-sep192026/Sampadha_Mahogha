// Second-person approval: when it is switched on, a report reaches clients only after an Admin
// other than its author has approved it. The database enforces it (migration 20261201000000);
// this file is its screens: the "Needs approval" note and Approve button in the report lists, the
// stop before the send summary, and the on/off switch under Users & access.
const approvalOn = () => state.ws?.approvalRequired === true;
const approvalMissing = (r) => approvalOn() && !r.approved && !r.voided;
const approvalCanApprove = (r) =>
  state.role === 'admin' && approvalMissing(r) && r.authorId !== state.user?.uid;

function approvalNote(r) {
  if (r.approved)
    return `<small class="report-approval"><span class="status green">Approved</span> by ${esc(r.approvedBy || 'an Admin')} · ${esc(r.approvedAt)}</small>`;
  if (!approvalMissing(r)) return '';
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
function approvalAsk({ title, points, confirm, danger }) {
  return new Promise((resolve) => {
    const dialog = document.createElement('dialog');
    dialog.className = 'send-summary';
    dialog.setAttribute('aria-labelledby', 'approvalAskTitle');
    dialog.innerHTML = `<form method="dialog"><h3 id="approvalAskTitle">${esc(title)}</h3><ul class="send-summary-warnings">${points.map((p) => `<li>${esc(p)}</li>`).join('')}</ul><div class="actions"><button type="button" class="btn secondary" data-ask-no autofocus>Go back</button>${confirm ? `<button type="button" class="btn ${danger ? 'danger' : 'primary'}" data-ask-yes>${esc(confirm)}</button>` : ''}</div></form>`;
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
    if (
      !(await approvalAsk({
        title: `Approve ${r.ref} for sending?`,
        points: [
          `Report: ${r.title}. Open its PDF and read it before you approve.`,
          'Your login and the time are recorded on the report and in the audit trail.',
          'After this the author can send it to clients without asking again. If the PDF is replaced, it needs approval again.',
          ...(clients ? [`It has already been sent to ${clients === 1 ? '1 client' : clients + ' clients'}, before approval was switched on.`] : []),
        ],
        confirm: 'Approve',
      }))
    )
      return;
    approve.disabled = true;
    try {
      const done = await Api.approveReport(r.id);
      await refreshWorkspace();
      show(state.page);
      toast(`${done.report_ref} approved.`);
    } catch (error) {
      approve.disabled = false;
      toast(error.message);
    }
    return;
  }
  const toggle = event.target.closest('[data-approval-switch]');
  if (!toggle) return;
  const on = toggle.dataset.approvalSwitch === 'on',
    message = document.querySelector('#approvalSwitchMessage');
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
      waiting = (state.ws?.reports || []).filter((r) => approvalMissing(r) && !r.recipients.length).length;
    return (
      users() +
      `<article class="card panel" style="margin-top:17px"><div class="panel-head"><div><h3>Second-person approval</h3><p>${on ? 'On: a report is sent to clients only after an Admin other than its author has approved it.' : 'Off: whoever creates a report can send it alone.'}</p></div><span class="status ${on ? 'green' : 'gray'}">${on ? 'On' : 'Off'}</span></div>${on && waiting ? `<p class="track-notes">${waiting} unsent ${waiting === 1 ? 'report is' : 'reports are'} waiting for approval, in the Multi Segment and Cash Segment lists.</p>` : ''}<div class="actions"><button type="button" class="btn ${on ? 'secondary' : 'primary'}" data-approval-switch="${on ? 'off' : 'on'}">${on ? 'Switch off' : 'Require approval'}</button></div><p id="approvalSwitchMessage" class="research-message" role="status"></p></article>`
    );
  };
}

if (typeof AUDIT_LABELS === 'object')
  Object.assign(AUDIT_LABELS, {
    'report.approved': 'Report approved for sending',
    'settings.second_approval': 'Second-person approval switched on or off',
  });
