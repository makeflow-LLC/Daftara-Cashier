// جهازان لمحل واحد يتصلان مباشرة على الشبكة نفسها بلا إنترنت (نقي): ما يُكتب في رمز QR، وتقسيم الرسائل.
// الاتصال WebRTC: كل جهاز يحتاج من الآخر اسمه وكلمته وبصمته وعناوينه. الوصف الكامل (SDP) طويل على رمز QR، فنكتب ما
// يتغيّر منه فقط ونعيد بناءه. الحروف A–Z و2–7 وحدها: رمز أصغر، ويقرؤه قارئ الباركود الموصول بالحاسوب بلا خطأ.
export const VERSION = 1;
const ABC = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const MARK = 'DFN';

export function toBase32(bytes) {
  let out = '', bits = 0, acc = 0;
  for (const b of bytes) { acc = (acc << 8) | b; bits += 8; while (bits >= 5) { bits -= 5; out += ABC[(acc >> bits) & 31]; acc &= (1 << bits) - 1; } }
  return bits ? out + ABC[(acc << (5 - bits)) & 31] : out;
}
export function fromBase32(text) {
  const out = [];
  let bits = 0, acc = 0;
  for (const ch of text) {
    const v = ABC.indexOf(ch);
    if (v < 0) return null;
    acc = (acc << 5) | v; bits += 5;
    if (bits >= 8) { bits -= 8; out.push((acc >> bits) & 255); acc &= (1 << bits) - 1; }
  }
  return out;
}
/** بصمة قصيرة لنص (FNV-1a، 32 خانة): يعرف بها الجهاز رمز محل آخر، ورمزًا قُرئ ناقصًا. ليست سرًا. */
export function tag(input) {
  let h = 0x811c9dc5;
  for (const c of typeof input === 'string' ? [...input].map((x) => x.charCodeAt(0) & 255) : input) h = Math.imul(h ^ c, 0x01000193) >>> 0;
  return [h >>> 24, (h >>> 16) & 255, (h >>> 8) & 255, h & 255];
}
const ascii = (s) => [...s].map((c) => c.charCodeAt(0));
const text = (b) => String.fromCharCode(...b);
const IPV4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/;
export const isPrivateIp = (ip) => { const m = IPV4.exec(ip); if (!m || m.slice(1).some((x) => Number(x) > 255)) return false; const [a, b] = [Number(m[1]), Number(m[2])]; return a === 10 || (a === 192 && b === 168) || (a === 172 && b >= 16 && b < 32) || (a === 169 && b === 254); };
const MDNS = /^([0-9a-f]{8})-([0-9a-f]{4})-([0-9a-f]{4})-([0-9a-f]{4})-([0-9a-f]{12})\.local$/i;
export const MAX_HOSTS = 4;

/** من وصف المتصفح إلى ما يلزم: { ufrag, pwd, print, hosts: [{ host, port }] }. ips: عناوين الجهاز كما يعرفها النظام نفسه. */
export function readSdp(sdp, ips = []) {
  const get = (re) => (re.exec(sdp) || [])[1] || '';
  const found = [];
  const ports = [];
  for (const m of sdp.matchAll(/a=candidate:\S+ 1 udp \d+ (\S+) (\d+) typ host/gi)) {
    if (!ports.includes(m[2])) ports.push(m[2]);
    if (isPrivateIp(m[1]) || MDNS.test(m[1])) found.push({ host: m[1].toLowerCase(), port: Number(m[2]) });
  }
  // المتصفح يخفي عنوان الجهاز أحيانًا خلف اسم .local لا تعرفه كل الشبكات: العنوان من النظام بالمنفذ نفسه أولًا
  const known = ips.filter(isPrivateIp).flatMap((host) => ports.slice(0, 2).map((port) => ({ host, port: Number(port) })));
  const hosts = [];
  for (const c of [...known, ...found.filter((x) => isPrivateIp(x.host)), ...found]) if (hosts.length < MAX_HOSTS && !hosts.some((x) => x.host === c.host && x.port === c.port)) hosts.push(c);
  return { ufrag: get(/a=ice-ufrag:(\S+)/), pwd: get(/a=ice-pwd:(\S+)/), print: get(/a=fingerprint:sha-256 (\S+)/i), hosts };
}

/** الرمز المعروض. kind: 'offer' (الجهاز الأول) أو 'answer'. shopId: لمحل واحد فقط. */
export function encodeSignal({ kind, shopId, ufrag, pwd, print, hosts }) {
  const fp = print.split(':').map((x) => parseInt(x, 16));
  if (!ufrag || !pwd || fp.length !== 32 || !hosts.length) throw new Error('nearby: incomplete signal');
  const b = [VERSION, kind === 'offer' ? 1 : 2, ...tag(shopId), ufrag.length, ...ascii(ufrag), pwd.length, ...ascii(pwd), ...fp, hosts.length];
  for (const c of hosts) {
    const m = MDNS.exec(c.host);
    if (m) { b.push(2); const hex = m.slice(1).join(''); for (let i = 0; i < 32; i += 2) b.push(parseInt(hex.slice(i, i + 2), 16)); } else b.push(1, ...c.host.split('.').map(Number));
    b.push(c.port >> 8, c.port & 255);
  }
  return MARK + toBase32([...b, ...tag(b)]);
}

/** { value } أو { error } بكلام يفهمه البائع. want: 'offer' أو 'answer'. */
export function decodeSignal(raw, { shopId, want }) {
  const s = String(raw || '').replace(/\s+/g, '').toUpperCase();
  const bad = { error: 'هذا ليس رمز الاتصال — امسح الرمز الظاهر على شاشة الجهاز الآخر' };
  if (!s.startsWith(MARK)) return bad;
  const all = fromBase32(s.slice(MARK.length));
  if (!all || all.length < 50) return { error: 'قُرئ الرمز ناقصًا — امسحه مرة أخرى' };
  const b = all.slice(0, -4);
  if (tag(b).some((x, i) => x !== all[all.length - 4 + i])) return { error: 'قُرئ الرمز ناقصًا — امسحه مرة أخرى' };
  if (b[0] !== VERSION) return { error: 'نسخة التطبيق مختلفة — حدّث الجهازين إلى آخر إصدار' };
  const kind = b[1] === 1 ? 'offer' : 'answer';
  if (kind !== want) return { error: want === 'offer' ? 'هذا رمز الجواب. اضغط على الجهاز الآخر «ابدأ من هنا» وامسح رمزه' : 'هذا رمز البداية. نريد الرمز الذي ظهر على الجهاز الثاني بعد أن مسح رمزك' };
  if (tag(shopId).some((x, i) => x !== b[2 + i])) return { error: 'هذا الجهاز لمحل آخر — الاتصال بين أجهزة المحل نفسه فقط' };
  let p = 6;
  const take = (n) => { const x = b.slice(p, p + n); p += n; if (x.length !== n) throw new Error('short'); return x; };
  try {
    const ufrag = text(take(take(1)[0])), pwd = text(take(take(1)[0]));
    if (!/^[A-Za-z0-9+/]{4,}$/.test(ufrag) || !/^[A-Za-z0-9+/]{22,}$/.test(pwd)) return bad;
    const print = take(32).map((x) => x.toString(16).padStart(2, '0').toUpperCase()).join(':');
    const hosts = [];
    for (let n = Math.min(take(1)[0], MAX_HOSTS); n > 0; n--) {
      const t = take(1)[0];
      const host = t === 2 ? take(16).map((x) => x.toString(16).padStart(2, '0')).join('').replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, '$1-$2-$3-$4-$5.local') : take(4).join('.');
      const [hi, lo] = take(2);
      if (t === 2 || isPrivateIp(host)) hosts.push({ host, port: hi * 256 + lo });
    }
    return hosts.length ? { value: { kind, ufrag, pwd, print, hosts } } : bad;
  } catch { return bad; }
}

/** يعيد بناء الوصف الذي يفهمه المتصفح. */
export function toSdp({ kind, ufrag, pwd, print, hosts }) {
  return `${['v=0', 'o=- 1 2 IN IP4 127.0.0.1', 's=-', 't=0 0', 'a=group:BUNDLE 0', 'm=application 9 UDP/DTLS/SCTP webrtc-datachannel', 'c=IN IP4 0.0.0.0',
    ...hosts.map((c, i) => `a=candidate:${i + 1} 1 udp ${2122260223 - i * 256} ${c.host} ${c.port} typ host generation 0`),
    `a=ice-ufrag:${ufrag}`, `a=ice-pwd:${pwd}`, `a=fingerprint:sha-256 ${print}`, `a=setup:${kind === 'offer' ? 'actpass' : 'active'}`, 'a=mid:0', 'a=sctp-port:5000', 'a=max-message-size:262144'].join('\r\n')}\r\n`;
}

// ---------- الرسائل ----------
export const FRAME = 16000;
/** رسالة ← قطع نصية قصيرة تمر في القناة. */
export function frames(message, id) {
  const s = JSON.stringify(message), n = Math.ceil(s.length / FRAME) || 1;
  return Array.from({ length: n }, (_, i) => `${id}:${i}:${n}:${s.slice(i * FRAME, (i + 1) * FRAME)}`);
}
/** يجمع القطع: push(قطعة) ← الرسالة كاملة أو null. القناة مرتّبة ولا تضيّع، فالقطع تصل بترتيبها. */
export function joiner(limit = 2000) {
  let id = null, parts = [];
  return (frame) => {
    const m = /^(\d+):(\d+):(\d+):/.exec(String(frame).slice(0, 40));
    if (!m) return null;
    const [i, n] = [Number(m[2]), Number(m[3])];
    if (i === 0) { id = m[1]; parts = []; }
    if (m[1] !== id || i !== parts.length || n > limit) { id = null; parts = []; return null; }
    parts.push(String(frame).slice(m[0].length));
    if (parts.length < n) return null;
    id = null;
    try { return JSON.parse(parts.join('')); } catch { return null; } finally { parts = []; }
  };
}

/** هل نتبادل مع هذا الجهاز؟ سبب الرفض أو null. */
export function helloProblem(me, hi) {
  if (!hi || hi.v !== VERSION) return 'نسخة التطبيق مختلفة — حدّث الجهازين إلى آخر إصدار';
  if (hi.shop !== me.shop) return 'هذا الجهاز لمحل آخر — الاتصال بين أجهزة المحل نفسه فقط';
  if (hi.device === me.device) return 'هذا هو الجهاز نفسه';
  if (hi.prefix === me.prefix) return 'الجهازان يعطيان أرقام الفواتير نفسها. وصّلهما بالإنترنت مرة واحدة ثم أعد الاتصال';
  return null;
}
