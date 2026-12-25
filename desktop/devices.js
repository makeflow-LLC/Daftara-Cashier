// أجهزة الكاشير الموصولة بالحاسوب غير طابعات ويندوز: طابعة الشبكة (منفذ 9100)، ومنافذ COM والمحوّلات USB
// (الميزان، شاشة الأرقام، درج USB). الصفحة ترسل بايتات جاهزة وتقرأ نصًّا؛ معناها في src/domain/devices.js.
'use strict';

const tcp = require('node:net');
const os = require('node:os');

// ---------- طابعة الشبكة ----------
/** الطابعات على شبكة المحل فقط: لا نرسل شيئًا إلى الإنترنت من هنا. */
function isLocal(host) {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (!m || m.slice(1).some((x) => Number(x) > 255)) return false;
  const [a, b] = [Number(m[1]), Number(m[2])];
  return a === 10 || a === 127 || (a === 192 && b === 168) || (a === 172 && b >= 16 && b <= 31) || (a === 169 && b === 254);
}

/** يرسل ثم ينتظر أن تستلم الطابعة كل شيء ويغلق. */
function sendNet(host, port, data) {
  return new Promise((resolve, reject) => {
    if (!isLocal(host)) { reject(new Error('NOT_LOCAL')); return; }
    const s = tcp.connect({ host, port });
    s.setTimeout(8000, () => s.destroy(new Error('ETIMEDOUT')));
    s.on('error', reject);
    s.on('data', () => {}); // حالة الطابعة (ASB): لا نحتاجها
    s.on('connect', () => s.end(data));
    s.on('close', (bad) => { if (!bad) resolve(); });
    s.on('finish', () => { setTimeout(() => s.destroy(), 3000).unref(); }); // طابعات لا تغلق من طرفها
  });
}

function knock(host, port, ms) {
  return new Promise((resolve) => {
    const s = tcp.connect({ host, port });
    const end = (ok) => { s.destroy(); resolve(ok); };
    s.setTimeout(ms, () => end(false));
    s.on('connect', () => end(true));
    s.on('error', () => end(false));
  });
}

/** عناوين هذا الحاسوب على شبكاته المحلية. */
const ownIps = () => Object.values(os.networkInterfaces()).flat().filter((n) => n && n.family === 'IPv4' && !n.internal && isLocal(n.address)).map((n) => n.address);

/** يبحث عن طابعات (منفذ 9100 مفتوح) على شبكات هذا الحاسوب: آخر خانة من 1 إلى 254. */
async function scanNet(port = 9100) {
  const own = ownIps();
  const hosts = [...new Set(own.map((a) => a.split('.').slice(0, 3).join('.')))].slice(0, 4)
    .flatMap((net) => Array.from({ length: 254 }, (_, i) => `${net}.${i + 1}`)).filter((h) => !own.includes(h));
  const found = [];
  const next = async () => { for (let h = hosts.shift(); h; h = hosts.shift()) if (await knock(h, port, 700)) found.push(h); };
  await Promise.all(Array.from({ length: 64 }, next));
  const n = (h) => h.split('.').reduce((a, x) => a * 256 + Number(x), 0);
  return found.sort((a, b) => n(a) - n(b));
}

// ---------- منافذ COM ----------
// المكتبة تُحمَّل عند أول حاجة فقط: من لا ميزان عنده لا يدفع ثمنها
const serial = () => require('serialport').SerialPort;

/** [{ path: 'COM3', label }] */
async function listPorts() {
  return (await serial().list()).map((p) => ({ path: p.path, label: p.friendlyName || [p.path, p.manufacturer].filter(Boolean).join(' — ') }));
}

const open = new Map(); // path → { port, baud, chain }

function openPort(path, baud) {
  const had = open.get(path);
  if (had && had.baud === baud && !had.dead) return had.ready.then(() => had);
  const before = had ? closePort(path) : Promise.resolve();
  const self = { baud, dead: false, onData: null, onClose: null };
  self.ready = before.then(() => new Promise((resolve, reject) => {
    const port = new (serial())({ path, baudRate: baud, autoOpen: false });
    self.port = port;
    port.on('data', (d) => { if (self.onData) self.onData(d); });
    port.on('close', () => { self.dead = true; if (open.get(path) === self) open.delete(path); if (self.onClose) self.onClose(); });
    port.on('error', () => {}); // الخطأ يصل صاحب الطلب من open/write
    port.open((e) => { if (e) { self.dead = true; if (open.get(path) === self) open.delete(path); reject(e); } else resolve(); });
  }));
  open.set(path, self);
  return self.ready.then(() => self);
}

function closePort(path) {
  const p = open.get(path);
  if (!p) return Promise.resolve();
  open.delete(path);
  p.onData = null;
  return p.ready.catch(() => {}).then(() => new Promise((r) => { if (p.port && p.port.isOpen) p.port.close(() => r()); else r(); }));
}

/** يكتب بايتات على المنفذ ويبقيه مفتوحًا (شاشة الأرقام تُكتب مع كل صنف). */
async function writePort(path, baud, data) {
  const p = await openPort(path, baud);
  await new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error('ETIMEDOUT')), 4000); // جهاز يوقف الإرسال (flow control)
    p.port.write(data, (e) => { if (e) { clearTimeout(t); reject(e); } else p.port.drain((e2) => { clearTimeout(t); if (e2) reject(e2); else resolve(); }); });
  });
}

// الميزان: قراءة مستمرة من منفذ واحد. poll: ما يُرسل كل ثلث ثانية ليردّ (فارغ = يرسل وحده).
let reading = null;
async function startReading(path, baud, poll, onText, onEnd) {
  await stopReading();
  const me = { path, timer: null };
  reading = me;
  const p = await openPort(path, baud);
  if (reading !== me) return;
  p.onData = (d) => onText(d.toString('latin1'));
  p.onClose = () => { clearInterval(me.timer); if (reading === me) { reading = null; onEnd(); } };
  if (poll) {
    const ask = () => p.port.write(Buffer.from(poll, 'latin1'), () => {});
    ask();
    me.timer = setInterval(ask, 330);
  }
}
async function stopReading() {
  const me = reading;
  reading = null;
  if (!me) return;
  clearInterval(me.timer);
  await closePort(me.path);
}

module.exports = { isLocal, ownIps, sendNet, scanNet, listPorts, writePort, closePort, startReading, stopReading };
