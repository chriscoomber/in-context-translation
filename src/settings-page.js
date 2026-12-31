/* The extension's settings page. */
(async () => {
  const fields = settingsFields(await loadTriggers());
  const status = h('span', { class: 'hint', role: 'status' });
  fields.el.addEventListener('input', () => { status.textContent = ''; });
  document.body.append(h('form', { class: 'settings', onsubmit: async (e) => {
    e.preventDefault();
    try {
      await saveTriggers(fields.read());
      new BroadcastChannel('in-context').postMessage('settings');
      status.textContent = 'Saved. Your project is up to date.';
    } catch (err) { status.textContent = `Could not save: ${err.message}`; }
  } }, h('h1', {}, 'In Context settings'), fields.el, h('div', { class: 'row' }, h('button', { class: 'btn primary' }, 'Save'), status)));
})();
