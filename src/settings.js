/* Settings, shared by the tool and the extension's settings page. */

const DEFAULT_TRIGGERS = ['STRING_PLACEHOLDER'];
const loadTriggers = async () => (await kvGet('settings'))?.triggers ?? DEFAULT_TRIGGERS;
const saveTriggers = (triggers) => kvSet('settings', { triggers });

function settingsFields(triggers) {
  const box = h('textarea', { rows: 6, spellcheck: 'false', 'aria-describedby': 'ic-trigger-help' });
  box.value = triggers.join('\n');
  return {
    el: h('div', { class: 'fields' },
      h('label', {}, 'Mark text automatically when it contains', box),
      h('p', { class: 'hint', id: 'ic-trigger-help' }, 'One per line. Any label containing one of these gets a red border, whatever else it says. Capitals matter. Leave this empty to turn it off.')),
    read: () => [...new Set(box.value.split('\n').map((s) => s.trim()).filter(Boolean))],
  };
}
