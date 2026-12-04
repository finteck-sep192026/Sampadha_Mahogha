// Two Admin controls added after the 4 Dec 2026 review. The database enforces both; this file is
// only their screens.
//
// 1. Signed agreement before research (migration 20261205010000): a switch at the foot of
//    Users & access. When on, a report cannot be delivered to a client with no signed Client
//    agreement. The card lists who that stops, before and after it is switched on.
// 2. CARE PaRRVA "outcome unknown" (migration 20261205020000): when a filing may have reached NSE
//    and no answer came back, it cannot be sent again until an Admin checks CARE PaRRVA and
//    records what it shows.

// ───────────── signed agreement before research ─────────────
let termsGate = null; // { required, missing: [{ login_id, name }] }, loaded when the card is shown

function termsGateCard() {
  if (!termsGate)
    return '<article class="card panel" style="margin-top:17px" data-terms-gate><div class="panel-head"><div><h3>Signed agreement before research</h3><p>Checking…</p></div></div></article>';
  const on = termsGate.required === true,
    missing = termsGate.missing || [],
    names = missing
      .slice(0, 30)
      .map((c) => `<li>${esc(c.login_id)} · ${esc(c.name)}</li>`)
      .join('');
  return `<article class="card panel" style="margin-top:17px" data-terms-gate="loaded"><div class="panel-head"><div><h3>Signed agreement before research</h3><p>${
    on
      ? 'On: a report can be sent only to clients who have signed the client agreement.'
      : 'Off: the send screen warns about a client with no signed agreement, but does not stop the report.'
  }</p></div><span class="status ${on ? 'green' : 'gray'}">${on ? 'On' : 'Off'}</span></div>${
    missing.length
      ? `<p class="track-notes">${missing.length} active ${missing.length === 1 ? 'client has' : 'clients have'} no signed agreement and ${on ? 'cannot be sent research' : 'would stop receiving research'}:</p><ul class="send-summary-warnings">${names}</ul>${missing.length > 30 ? `<p class="track-notes">…and ${missing.length - 30} more, on the Compliance page.</p>` : ''}`
      : '<p class="track-notes">Every active client with a subscription has a signed agreement.</p>'
  }<div class="actions"><button type="button" class="btn ${on ? 'secondary' : 'primary'}" data-terms-switch="${on ? 'off' : 'on'}">${on ? 'Switch off' : 'Require a signed agreement'}</button></div><p id="termsSwitchMessage" class="research-message" role="status"></p></article>`;
}

async function termsGateLoad(card) {
  try {
    termsGate = await Api.termsGateStatus();
    card.outerHTML = termsGateCard();
  } catch (error) {
    // Before the migration is applied the function does not exist: say nothing rather than alarm.
    card.remove();
  }
}

if (typeof pages === 'object' && typeof pages.users === 'function') {
  const users = pages.users;
  pages.users = () => {
    if (state.role !== 'admin') return users();
    termsGate = null; // read again each time the page is opened
    return users() + termsGateCard();
  };
  new MutationObserver(() => {
    const card = document.querySelector('[data-terms-gate=""]');
    if (!card) return;
    card.dataset.termsGate = 'loading';
    termsGateLoad(card);
  }).observe(document.querySelector('#content'), { childList: true, subtree: true });
}

document.querySelector('#content').addEventListener('click', async (event) => {
  const toggle = event.target.closest('[data-terms-switch]');
  if (!toggle) return;
  const on = toggle.dataset.termsSwitch === 'on',
    missing = (termsGate?.missing || []).length;
  if (
    !(await approvalAsk(
      on
        ? {
            title: 'Require a signed agreement before research is sent?',
            points: [
              'From now on a report cannot be delivered to a client who has no signed client agreement on record.',
              missing
                ? `${missing} active ${missing === 1 ? 'client has' : 'clients have'} not signed and will stop receiving research until they do. Send them the agreement first (Compliance) if that is not what you want.`
                : 'Every active client has signed, so nobody is stopped today.',
              'A send that includes such a client is refused and names them, so the analyst can untick them.',
            ],
            confirm: 'Switch on',
            danger: missing > 0,
          }
        : {
            title: 'Stop requiring a signed agreement?',
            points: [
              'Research can again be sent to a client who has not signed the client agreement.',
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
    await Api.setTermsRequired(on);
    termsGate = await Api.termsGateStatus();
    document.querySelector('[data-terms-gate]').outerHTML = termsGateCard();
    const after = document.querySelector('#termsSwitchMessage');
    if (after)
      after.textContent = on
        ? 'A signed agreement is now required before research is sent.'
        : 'A signed agreement is no longer required.';
  } catch (error) {
    toggle.disabled = false;
    const message = document.querySelector('#termsSwitchMessage');
    if (message) message.textContent = error.message;
  }
});

// ───────────── CARE PaRRVA: outcome unknown ─────────────
// Shown under the report's CARE PaRRVA line (research-reports.js, cash-segment.js).
function parrvaResolveControls(r) {
  if (state.role !== 'admin')
    return '<p class="research-message">It cannot be sent again until an Admin has checked CARE PaRRVA and recorded what it shows.</p>';
  return `<div class="actions"><button type="button" class="btn secondary" data-parrva-resolve="${esc(r.id)}" data-received="yes">CARE PaRRVA shows it</button><button type="button" class="btn secondary" data-parrva-resolve="${esc(r.id)}" data-received="no">CARE PaRRVA does not show it</button></div>`;
}

// → the note the Admin typed, or null if they went back
function parrvaResolveAsk(r, received) {
  const dialog = document.createElement('dialog');
  dialog.className = 'send-summary';
  dialog.setAttribute('aria-labelledby', 'parrvaResolveTitle');
  dialog.innerHTML = `<form method="dialog"><h3 id="parrvaResolveTitle">${esc(r.ref)}: ${received ? 'record as received by CARE PaRRVA?' : 'record as not received?'}</h3><ul class="send-summary-warnings"><li>${
    received
      ? 'The report will show as Accepted and cannot be filed again.'
      : 'The report will show as Failed and can be sent to CARE PaRRVA again. If NSE did receive it, sending again files the same advice twice.'
  }</li><li>Look the advice up in CARE PaRRVA before you answer. Your name and note go in the audit trail.</li></ul><label class="field">What you checked *<textarea name="note" rows="3" minlength="5" maxlength="300" required placeholder="For example: looked up the advice name in CARE PaRRVA at 15:40, not listed"></textarea></label><div class="actions"><button type="button" class="btn secondary" data-ask-no>Go back</button><button type="submit" class="btn ${received ? 'primary' : 'danger'}">${received ? 'Record as received' : 'Record as not received'}</button></div></form>`;
  document.body.append(dialog);
  return new Promise((resolve) => {
    let note = null;
    dialog.querySelector('[data-ask-no]').onclick = () => dialog.close();
    dialog.querySelector('form').onsubmit = () => {
      note = dialog.querySelector('textarea').value.trim();
    };
    dialog.onclose = () => {
      dialog.remove();
      resolve(note);
    };
    dialog.showModal();
    dialog.querySelector('textarea').focus();
  });
}

document.querySelector('#content').addEventListener('click', async (event) => {
  const button = event.target.closest('[data-parrva-resolve]');
  if (!button) return;
  const r = (state.ws?.reports || []).find((x) => x.id === button.dataset.parrvaResolve);
  if (!r) return;
  const received = button.dataset.received === 'yes',
    note = await parrvaResolveAsk(r, received);
  if (note === null) return;
  button.disabled = true;
  try {
    await Api.resolveParrvaOutcome(r.id, received, note);
    await refreshWorkspace();
    show(state.page);
    toast(`${r.ref}: recorded as ${received ? 'received' : 'not received'} by CARE PaRRVA.`);
  } catch (error) {
    button.disabled = false;
    toast(error.message);
  }
});
