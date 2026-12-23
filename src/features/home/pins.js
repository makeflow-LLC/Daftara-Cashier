// «اختصاراتك» في الرئيسية: المستخدم يختار حتى 8 أعمال، وترتيبها ترتيب اختياره. تُحفظ لهذا الجهاز (prefs.pins).
import { h, fill, num } from '../../ui/dom.js';
import { icon } from '../../ui/icons.js';
import { button } from '../../ui/components.js';
import { openSheet, toast } from '../../ui/overlay.js';
import { feedback } from '../../ui/feedback.js';
import { ACTIONS, PIN_MAX, allowedAction, pinnedActions } from '../../domain/actions.js';
import { readPrefs, savePrefs } from '../settings/settings.js';
import { actionCtx } from '../actions.js';

export function editPins(onSaved) {
  const ctx = actionCtx();
  let ids = pinnedActions(readPrefs().pins, ctx).map((a) => a.id);
  const grid = h('div', { class: 'pin-grid' });
  const count = h('p', { class: 'muted small' });
  const save = (pins) => { savePrefs({ ...readPrefs(), pins }); onSaved(); };
  function toggle(id) {
    if (ids.includes(id)) ids = ids.filter((x) => x !== id);
    else if (ids.length >= PIN_MAX) { feedback.error(); toast(`${PIN_MAX} اختصارات على الأكثر — أزل واحدًا أولًا`); return; } else ids = [...ids, id];
    feedback.tap(); paint();
  }
  function paint() {
    fill(count, 'اضغط لتضيف أو تزيل. الرقم هو ترتيبه في الرئيسية — اخترت ', num(`${ids.length}/${PIN_MAX}`));
    fill(grid, ...ACTIONS.filter((a) => a.pin && allowedAction(a, ctx)).map((a) => {
      const at = ids.indexOf(a.id);
      return h('button', { class: `hub-tile hub-${a.tone} pin ${at >= 0 ? 'on' : ''}`, type: 'button', 'aria-pressed': at >= 0 ? 'true' : 'false', onclick: () => toggle(a.id) },
        at >= 0 ? h('span', { class: 'pin-n num' }, String(at + 1)) : null, h('span', { class: 'hub-ic' }, icon(a.icon, 24)), h('span', { class: 'hub-label' }, a.label));
    }));
  }
  paint();
  openSheet((close) => h('div', null, count, grid,
    h('div', { class: 'pin-foot' },
      button('حفظ', { block: true, size: 'lg', icon: 'check', onclick: () => {
        if (!ids.length) { feedback.error(); toast('اختر اختصارًا واحدًا على الأقل', { kind: 'error' }); return; }
        save(ids); feedback.ok(); close();
      } }),
      button('أعدها كما كانت', { kind: 'text', onclick: () => { save(null); close(); } }))), { title: 'اختصاراتك في الرئيسية' });
}
