// تنبيهات تصل والتطبيق مغلق (أندرويد): تُجدول على الجوال نفسه لسبعة أيام قادمة — تنبيه الصباح بما حلّ موعده
// (أقساط، طلبيات، شيكات، رواتب، دفعات التجار) وتنبيه «ملخص اليوم جاهز» في ساعة تقرير المساء.
// يُعاد الجدول عند فتح التطبيق وعند الخروج منه وبعد كل تغيير في البيانات، فيبقى مطابقًا لآخر حال.
// لا خادم ولا إنترنت: أندرويد نفسه يُطلق التنبيه في وقته. على الحاسوب والمتصفح: تنبيه النظام والتطبيق مفتوح.
import { agendaFor, notificationPlan, notifySettings, morningMessage, dueOnDay, NOTIFY_IDS } from '../domain/agenda.js';
import { localDay } from '../domain/offers.js';

const KEY = 'notify';
const CHANNEL = 'cashier-daily';
const TOLD_KEY = 'notify:morningTold';

export function createNotifier(app, { navigate = () => {}, toast = () => {}, dailySettings = () => ({ enabled: false }) } = {}) {
  const plugin = () => {
    const C = globalThis.Capacitor;
    return C && (!C.isNativePlatform || C.isNativePlatform()) ? C.Plugins?.LocalNotifications || null : null;
  };
  let timer = null, running = null, again = false, channelReady = false;

  const n = {
    /** على هذا الجهاز تصل التنبيهات والتطبيق مغلق؟ (أندرويد فقط) */
    native: () => !!plugin(),
    async settings() { return notifySettings(await app.meta.get(KEY)); },
    async save(patch) {
      await app.meta.set(KEY, { ...(await n.settings()), ...patch });
      await n.reschedule();
    },
    /** 'granted' | 'denied' | 'prompt' | 'unsupported' */
    async permission() {
      const p = plugin();
      if (p) {
        try { const r = await p.checkPermissions(); return r.display === 'granted' ? 'granted' : r.display === 'denied' ? 'denied' : 'prompt'; } catch { return 'unsupported'; }
      }
      const N = globalThis.Notification;
      if (!N) return 'unsupported';
      return N.permission === 'granted' ? 'granted' : N.permission === 'denied' ? 'denied' : 'prompt';
    },
    /** يطلب الإذن (أندرويد 13+ يسأل المستخدم). يرجع الحال بعد الطلب. */
    async request() {
      const p = plugin();
      try {
        if (p) await p.requestPermissions();
        else if (globalThis.Notification) await Notification.requestPermission();
      } catch { /* */ }
      const st = await n.permission();
      if (st === 'granted') await n.reschedule();
      return st;
    },
    /** الجدول المحسوب الآن (للعرض والاختبار). */
    async plan(now = Date.now()) {
      if (!app.shop) return [];
      const s = await n.settings();
      if (!s.enabled) return [];
      const sources = await app.agenda.sources({ stock: false });
      const cur = app.shop?.base_currency || 'ILS';
      const daily = app.can('reports') ? dailySettings() : { enabled: false };
      return notificationPlan({
        now, today: localDay(new Date(now)), daily, notify: s, shopName: app.shop?.name || '',
        agendaOn: (day) => agendaFor(sources, day, { currency: cur, stock: false }),
      });
    },
    /** يلغي ما جُدول سابقًا ويجدول من جديد. آمن للاستدعاء كثيرًا (لا يعمل اثنان معًا). */
    async reschedule() {
      const p = plugin();
      if (!p) return [];
      if (running) { again = true; return running; }
      running = (async () => {
        try {
          if ((await n.permission()) !== 'granted') return [];
          if (!channelReady) {
            try { await p.createChannel({ id: CHANNEL, name: 'مواعيد المحل وملخص اليوم', description: 'الأقساط والشيكات والرواتب وما حلّ موعده، وملخص المبيعات كل مساء', importance: 4, visibility: 1 }); } catch { /* */ }
            channelReady = true;
          }
          const pending = await p.getPending().catch(() => ({ notifications: [] }));
          const ours = (pending.notifications || []).filter((x) => x.id >= NOTIFY_IDS.from && x.id <= NOTIFY_IDS.to).map((x) => ({ id: x.id }));
          if (ours.length) await p.cancel({ notifications: ours });
          const list = await n.plan();
          if (list.length) {
            await p.schedule({
              notifications: list.map((x) => ({
                id: x.id, title: x.title, body: x.body, largeBody: x.body, channelId: CHANNEL, smallIcon: 'ic_stat_daftara', iconColor: '#0e7a51', autoCancel: true,
                // بلا منبّه «دقيق»: لا إذن خاص ولا شاشة إعدادات، وأندرويد يُطلقه في وقته تقريبًا
                isExactNotification: false,
                schedule: { at: new Date(x.at), allowWhileIdle: true },
                extra: { route: x.route },
              })),
            });
          }
          return list;
        } catch (e) { console.warn('notify', e); return []; }
        finally {
          running = null;
          if (again) { again = false; n.reschedule(); }
        }
      })();
      return running;
    },
    /** الحاسوب والمتصفح (والتطبيق مفتوح): تنبيه الصباح مرة في اليوم بعد ساعته. */
    async tick(now = new Date()) {
      if (plugin() || !app.shop) return;
      const s = await n.settings();
      if (!s.enabled || !s.morning) return;
      const [hh, mm] = s.morningTime.split(':').map(Number);
      if (now.getHours() * 60 + now.getMinutes() < hh * 60 + mm) return;
      const day = localDay(now);
      if ((await app.meta.get(TOLD_KEY)) === day) return;
      await app.meta.set(TOLD_KEY, day);
      const msg = morningMessage(dueOnDay(await app.agenda.on(day, { stock: false })));
      if (!msg) return;
      toast(`🗓 ${msg.title}`, { kind: 'info', ms: 7000 });
      if (globalThis.Notification && Notification.permission === 'granted') {
        try { const x = new Notification(msg.title, { body: msg.body, tag: `morning-${day}` }); x.onclick = () => { window.focus(); navigate(msg.route); }; } catch { /* */ }
      }
    },
    start() {
      const p = plugin();
      if (p) {
        // الضغط على التنبيه يفتح الشاشة المعنية
        p.addListener('localNotificationActionPerformed', (e) => {
          const route = e?.notification?.extra?.route;
          if (route) setTimeout(() => navigate(route), 300);
        });
        setTimeout(() => n.reschedule(), 4000);
        // بعد أي تغيير (دفعة قسط، شيك صُرف، راتب دُفع…): جدول جديد بعد هدوء قصير
        app.bus.on('data', () => { clearTimeout(timer); timer = setTimeout(() => n.reschedule(), 20000); });
        app.bus.on('shop', () => { clearTimeout(timer); timer = setTimeout(() => n.reschedule(), 3000); });
        document.addEventListener('visibilitychange', () => { if (document.hidden) { clearTimeout(timer); n.reschedule(); } });
        return;
      }
      setTimeout(() => n.tick().catch(() => {}), 8000);
      setInterval(() => n.tick().catch(() => {}), 60000);
    },
  };
  return n;
}
