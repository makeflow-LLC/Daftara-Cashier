// تشغيل عمل من domain/actions.js: شاشة تُفتح، أو ورقة تبدأ في مكانها (قبض دفعة، دين جديد، مصروف).
// منه اختصارات الرئيسية والبحث الشامل.
import { app } from '../core/app.js';
import { navigate } from '../core/router.js';
import { pickCustomer } from './customers/picker.js';
import { expenseSheet } from './expenses/expenses.js';
import { textSizeSheet } from './settings/settings.js';

/** صلاحيات من يستعمل الجهاز الآن، كما تطلبها allowedAction. */
export const actionCtx = () => ({ can: (p) => app.can(p), feature: (f) => app.feature(f), owner: !app.staff || !!app.user?.owner });

/** صفحة الزبون وورقة الدفعة أو الدين مفتوحة فيها. */
export const openCustomer = (id, what = null) => navigate(`/customers/view?id=${id}${what ? `&do=${what}` : ''}`);

async function forCustomer(what, title) {
  // قراءة فقط (انتهى الاشتراك): الحفظ مرفوض، فلا نبدأ ورقة لا تُحفظ
  if (app.license.compute().readOnly) { navigate('/subscribe'); return; }
  const c = await pickCustomer({ title });
  if (c) openCustomer(c.id, what);
}

const RUN = {
  collect: () => forCustomer('payment', 'ممن استلمت الدفعة؟'),
  debt: () => forCustomer('debt', 'على من الدين؟'),
  textsize: () => textSizeSheet(),
  expense: () => (app.license.compute().readOnly ? navigate('/subscribe') : expenseSheet()),
};

export function runAction(a) {
  if (a.run && RUN[a.run]) RUN[a.run]();
  else navigate(a.path);
}
