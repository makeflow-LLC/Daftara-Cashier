// إعدادات البناء: يكتبها scripts/build-www.mjs في www/config.js من متغيرات البيئة
// (SUPABASE_URL و SUPABASE_ANON_KEY) — لا شيء منها مكتوب في الكود.
// بدونها يعمل التطبيق كاملًا على الجهاز، والمزامنة متوقفة فقط.
const c = globalThis.CASHIER_CONFIG || {};

export const config = Object.freeze({
  supabaseUrl: c.supabaseUrl || '',
  supabaseAnonKey: c.supabaseAnonKey || '',
  raffUrl: c.raffUrl || '',          // خادم «رفّ» للربط مع المتجر (فارغ = raffy.sbs)
  flavor: c.flavor || 'web',        // direct | play | web
  version: c.version || 'dev',
  build: c.build || 0,
  release: !!c.release,              // إصدار للزبائن (من وسم v1.0.0)، لا نسخة تجريبية
  get syncEnabled() { return !!(this.supabaseUrl && this.supabaseAnonKey); },
});
