// اتصال مباشر بين أجهزة المحل على الشبكة نفسها بلا إنترنت (app.nearby). الرموز في domain/nearby.js، والسجلات في sync/nearby.js.
// جهاز يعرض رمزًا، والثاني يمسحه ويعرض جوابه، فيمسحه الأول. بعدها كل ما يُحفظ على جهاز يصل إلى الآخر خلال لحظات.
// الاتصال يبقى ما دام التطبيق مفتوحًا على الجهازين؛ إن انقطع يُعاد بمسح جديد، وما لم يصل يصل عندها (أو مع الإنترنت).
import { VERSION, readSdp, encodeSignal, decodeSignal, toSdp, frames, joiner, helloProblem } from '../domain/nearby.js';
import { pendingRows, recentRows, applyPeer } from '../sync/nearby.js';

const GATHER_MS = 2500;
const FLUSH_MS = 150;
const LOST_MS = 10000;
const HIGH_WATER = 1 << 20;
const say = (message) => new Error(message);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** عناوين هذا الجهاز كما يعرفها النظام (أندرويد وويندوز)، أو [] في المتصفح. */
async function systemIps() {
  try {
    if (globalThis.cashierDesktop?.ips) return await globalThis.cashierDesktop.ips();
    const p = globalThis.Capacitor?.isNativePlatform?.() ? globalThis.Capacitor.Plugins.ThermalPrinter : null;
    if (p) return (await p.netIps()).ips || [];
  } catch { /* نسخة أقدم من التطبيق */ }
  return [];
}

export function createNearby(app, { bus, Peer = () => globalThis.RTCPeerConnection, ips = systemIps } = {}) {
  const links = new Set();
  let draft = null;          // اتصال لم يكتمل: { pc, dc, kind }
  let seq = 0, timer = null, lock = null, off = null;
  const me = () => ({ t: 'hi', v: VERSION, shop: app.ctx.shopId, device: app.ctx.deviceId, prefix: app.ctx.prefix, name: app.user?.name || '' });
  const changed = () => bus.emit('nearby', repo.status);

  async function awake() {
    const want = repo.live();
    try {
      if (want && !lock && document.visibilityState === 'visible') { lock = await navigator.wakeLock?.request('screen') || null; if (lock) lock.addEventListener('release', () => { lock = null; }); }
      if (!want && lock) { const l = lock; lock = null; await l.release(); }
    } catch { lock = null; }
  }

  function make() {
    const P = Peer();
    if (!P) throw say('هذا الجهاز لا يدعم الاتصال المباشر — حدّث المتصفح أو أندرويد');
    return new P({ iceServers: [] });
  }
  /** رمز هذا الجهاز بعد أن يعرف المتصفح عناوينه. */
  async function codeOf(pc, kind) {
    if (pc.iceGatheringState !== 'complete') {
      await Promise.race([new Promise((r) => pc.addEventListener('icegatheringstatechange', () => { if (pc.iceGatheringState === 'complete') r(); })), sleep(GATHER_MS)]);
    }
    const s = readSdp(pc.localDescription.sdp, await ips());
    if (!s.hosts.length) throw say('الجهاز غير متصل بشبكة. صِل الجهازين بالراوتر نفسه (ولو بلا إنترنت)، أو شغّل نقطة اتصال من أحدهما');
    return encodeSignal({ kind, shopId: app.ctx.shopId, ...s });
  }
  function drop() {
    if (!draft) return;
    const d = draft;
    draft = null;
    d.pc.close();
  }

  // ---------- قناة مفتوحة ----------
  function attach(pc, dc, mine) {
    const join = joiner();
    const link = { id: ++seq, name: '', device: null, live: false, got: 0, sent: 0, cursor: 0, skip: new Set(), out: Promise.resolve(), in: Promise.resolve(), closed: false };
    link.post = async (message) => {
      for (const f of frames(message, ++seq)) {
        while (dc.bufferedAmount > HIGH_WATER && !link.closed) await sleep(20);
        if (link.closed || dc.readyState !== 'open') throw say('closed');
        dc.send(f);
      }
    };
    /** يرسل ما كُتب منذ آخر مرة، واحدة بعد واحدة. */
    link.flush = () => {
      link.out = link.out.then(async () => {
        if (!link.live || link.closed) return;
        const { messages, cursor } = await pendingRows(app.db, link.cursor, link.skip);
        for (const m of messages) { await link.post(m); link.sent += m.rows.length; }
        link.cursor = cursor;
        if (messages.length) changed();
      }).catch((e) => { if (!link.closed) console.warn('nearby send', e); });
      return link.out;
    };
    link.close = (reason = null) => {
      if (link.closed) return;
      const was = link.live;
      link.closed = true; link.live = false;
      links.delete(link);
      if (draft === mine) draft = null;
      try { dc.close(); } catch { /* مغلقة */ }
      pc.close();
      changed(); awake();
      bus.emit('nearby:closed', { name: link.name, reason, was });
    };
    async function hello(m) {
      const bad = helloProblem(me(), m) || ([...links].some((l) => l !== link && l.device === m.device && l.live) ? 'هذا الجهاز متصل من قبل' : null);
      if (bad) { await link.post({ t: 'no', why: bad }).catch(() => {}); await sleep(200); link.close(bad); return; }
      link.device = m.device; link.live = true;
      link.name = `${m.name ? `${String(m.name).slice(0, 40)} — ` : ''}الجهاز ${String(m.prefix).slice(0, 3)}`;
      if (draft === mine) draft = null;
      changed(); awake();
      bus.emit('nearby:open', { name: link.name });
      // أولًا ما قد فاته مما رُفع من قبل، ثم ما لم يُرفع
      link.out = link.out.then(async () => { for (const x of await recentRows(app.db, m.last || new Date(Date.now() - 7 * 86400000).toISOString())) await link.post(x); }).catch((e) => { if (!link.closed) console.warn('nearby catch-up', e); });
      link.flush();
    }
    async function take(m) {
      if (m.t === 'no') { link.close(String(m.why || '').slice(0, 160)); return; }
      if (m.t === 'hi') { if (!link.live) await hello(m); return; }
      if (m.t !== 'rows' || !link.live) return;
      const r = await applyPeer(app.db, m, { shopId: app.ctx.shopId });
      for (const s of r.seqs) link.skip.add(s);
      if (!r.changed) return;
      link.got += r.changed;
      bus.emit('data', { tables: [m.table], source: 'remote' });
      if (app.sync) app.sync.refreshPending();
      changed();
    }
    dc.onmessage = (e) => { const m = join(e.data); if (m && typeof m === 'object') link.in = link.in.then(() => take(m)).catch((x) => console.error('nearby receive', x)); };
    dc.onclose = () => link.close();
    let lost = null;
    pc.addEventListener('connectionstatechange', () => {
      clearTimeout(lost);
      if (pc.connectionState === 'failed' || pc.connectionState === 'closed') link.close();
      // انقطاع قصير يعود وحده؛ ما طال فهو جهاز أُغلق أو ابتعد، ولا نقول «متصل» وهو ليس كذلك
      else if (pc.connectionState === 'disconnected') lost = setTimeout(() => link.close(), LOST_MS);
    });
    const open = async () => { const last = (await app.db.meta.get('lastSyncAt'))?.value || null; link.post({ ...me(), last }).catch(() => {}); };
    if (dc.readyState === 'open') open(); else dc.onopen = open;
    links.add(link);
    return link;
  }

  function flushSoon() {
    if (timer || !repo.live()) return;
    timer = setTimeout(() => { timer = null; for (const l of links) if (l.live) l.flush(); }, FLUSH_MS);
  }

  const repo = {
    supported: () => !!Peer(),
    /** يلزم أن يكون الجهاز قد عرف حرفه من الخادم: جهازان بالحرف نفسه يكرران أرقام الفواتير. */
    get status() { return { step: draft ? draft.kind : null, links: [...links].filter((l) => l.live).map(({ id, name, got, sent }) => ({ id, name, got, sent })) }; },
    live: () => [...links].some((l) => l.live),
    /** الجهاز الأول: يرجع رمزه. */
    async host() {
      drop();
      const pc = make();
      const mine = { pc, kind: 'offer' };
      draft = mine;
      attach(pc, pc.createDataChannel('dc'), mine);
      await pc.setLocalDescription(await pc.createOffer());
      return codeOf(pc, 'offer');
    },
    /** الجهاز الثاني: يقرأ رمز الأول ويرجع جوابه. */
    async join(raw) {
      const r = decodeSignal(raw, { shopId: app.ctx.shopId, want: 'offer' });
      if (r.error) throw say(r.error);
      drop();
      const pc = make();
      const mine = { pc, kind: 'answer' };
      draft = mine;
      pc.ondatachannel = (e) => attach(pc, e.channel, mine);
      await pc.setRemoteDescription({ type: 'offer', sdp: toSdp(r.value) });
      await pc.setLocalDescription(await pc.createAnswer());
      return codeOf(pc, 'answer');
    },
    /** الأول يقرأ جواب الثاني، فيبدأ الاتصال. */
    async accept(raw) {
      if (!draft || draft.kind !== 'offer') throw say('ابدأ الاتصال من جديد');
      const r = decodeSignal(raw, { shopId: app.ctx.shopId, want: 'answer' });
      if (r.error) throw say(r.error);
      await draft.pc.setRemoteDescription({ type: 'answer', sdp: toSdp(r.value) });
    },
    cancel() { drop(); changed(); },
    close(id) { for (const l of [...links]) if (l.id === id) l.close('user'); },
    start() {
      if (off) return;
      off = bus.on('data', flushSoon);
      document.addEventListener('visibilitychange', awake);
    },
  };
  return repo;
}
