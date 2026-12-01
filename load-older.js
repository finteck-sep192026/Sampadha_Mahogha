// The Audit trail and Email delivery pages show the newest 500 entries; this adds the button that
// loads the next 500 older ones (api.js keeps the depth and reloads the lists).
const LOAD_OLDER = { audit: 'audit', emails: 'mails' }; // page → log name in api.js
for (const [page, log] of Object.entries(LOAD_OLDER)) {
  const original = pages[page];
  if (typeof original !== 'function') continue;
  pages[page] = () =>
    original() +
    (state.ws?.[log + 'More']
      ? `<div class="load-older"><button type="button" class="btn secondary" data-load-older="${log}">Load older entries</button><span role="status">Showing the newest ${(state.ws[log === 'audit' ? 'audit' : 'mails'] || []).length}.</span></div>`
      : '');
}
document.querySelector('#content').addEventListener('click', async (event) => {
  const button = event.target.closest('[data-load-older]');
  if (!button) return;
  button.disabled = true;
  button.textContent = 'Loading…';
  try {
    Api.loadOlder(button.dataset.loadOlder);
    await refreshWorkspace();
    show(state.page);
  } catch (error) {
    button.disabled = false;
    button.textContent = 'Load older entries';
    toast(error.message);
  }
});
