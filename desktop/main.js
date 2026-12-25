// دفترة كاشير للحاسوب (ويندوز): نفس ملفات التطبيق داخل نافذة Electron، تعمل بلا إنترنت.
// القارئ (USB) يكتب الباركود كلوحة مفاتيح، فلا حاجة لكاميرا.
//
// الحماية (مع أكواد الاشتراك الموقّعة وتحقق الخادم):
//  - الملفات تُحمَّل من app.asar فقط، وويندوز يتحقق من بصمته المحفوظة داخل البرنامج نفسه
//    (Electron fuses: EnableEmbeddedAsarIntegrityValidation + OnlyLoadAppFromAsar): تعديل الكود يوقف التشغيل.
//  - لا أدوات مطوّر في النسخة المثبّتة، ولا تشغيل كـ Node، ولا تمرير خيارات تصحيح.
'use strict';

const { app, BrowserWindow, ipcMain, shell, Menu, protocol, net } = require('electron');
const path = require('node:path');
const fs = require('node:fs');
const crypto = require('node:crypto');
const { execFile, execFileSync } = require('node:child_process');
const { pathToFileURL } = require('node:url');
const spooler = require('./spooler.js');
const devices = require('./devices.js');

const WWW = path.join(__dirname, 'www');
const ORIGIN = 'app://cashier';

// أصل ثابت (app://cashier) بدل file://: وحدات ES تعمل، وقاعدة البيانات (IndexedDB) ثابتة بين التحديثات
protocol.registerSchemesAsPrivileged([
  { scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true } },
]);

// النسخة المثبّتة لا تقبل أدوات التصحيح عن بُعد (منها يُعبث بالصفحة وبالتفعيل)
if (app.isPackaged && ['remote-debugging-port', 'remote-debugging-pipe', 'inspect', 'inspect-brk', 'js-flags'].some((s) => app.commandLine.hasSwitch(s))) {
  app.exit(1);
}

let mainWindow = null; // نافذة البائع (شاشة الزبون نافذة أخرى)
if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    const w = mainWindow;
    if (w) { if (w.isMinimized()) w.restore(); w.focus(); }
  });
}

/* ---------- رقم الجهاز: بصمة MachineGuid في ويندوز (تبقى بعد إعادة التثبيت) ---------- */
function deviceKey() {
  let id = null;
  if (process.platform === 'win32') {
    try {
      const out = execFileSync('reg', ['query', 'HKLM\\SOFTWARE\\Microsoft\\Cryptography', '/v', 'MachineGuid'], { encoding: 'utf8', windowsHide: true });
      const m = /MachineGuid\s+REG_SZ\s+([0-9a-fA-F-]+)/.exec(out);
      if (m) id = 'win-' + m[1].toLowerCase();
    } catch (e) { /* ننزل إلى الرقم المحفوظ */ }
  }
  if (!id) {
    const file = path.join(app.getPath('userData'), 'device-id');
    try { id = fs.readFileSync(file, 'utf8').trim(); } catch (e) { /* أول تشغيل */ }
    if (!id) {
      id = 'pc-' + crypto.randomUUID();
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, id);
    }
  }
  return crypto.createHash('sha256').update('cashier|' + id).digest('hex').slice(0, 32);
}

/* ---------- تاريخ أول تشغيل (بداية التجربة) ---------- */
function installedAt() {
  const file = path.join(app.getPath('userData'), 'installed-at');
  try { const t = Number(fs.readFileSync(file, 'utf8')); if (t > 0) return t; } catch (e) { /* أول تشغيل */ }
  const t = Date.now();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, String(t));
  return t;
}

ipcMain.handle('info', () => ({
  deviceKey: deviceKey(),
  installedAt: installedAt(),
  version: app.getVersion(),
  os: process.platform,
}));

/* ---------- أجهزة الكاشير: الطابعات والدرج والميزان وشاشة الزبون ---------- */
const printerNames = async (ev) => (await ev.sender.getPrintersAsync()).map((p) => ({ name: p.name, label: p.displayName || p.name }));
// الخطأ يصل الصفحة رمزًا (وهي تقوله بالعربية)، لا نصًّا من ويندوز
const answer = async (work) => { try { const r = await work(); return { ok: true, ...(r === undefined ? {} : { value: r }) }; } catch (e) { return { ok: false, code: String(e.code || e.message || 'FAILED').slice(0, 80) }; } };
const isCom = (p) => typeof p === 'string' && (process.platform === 'win32' ? /^COM\d{1,3}$/i.test(p) : p.startsWith('/dev/'));
const isBaud = (b) => Number.isInteger(b) && b >= 300 && b <= 921600;

ipcMain.handle('printers', printerNames);
ipcMain.handle('warm', () => { spooler.warm(); });
/** target: { kind: 'win', name } | { kind: 'net', host, port } | { kind: 'com', path, baud }، والبيانات base64 */
ipcMain.handle('send', (ev, target, b64) => answer(async () => {
  const data = Buffer.from(String(b64), 'base64');
  if (!data.length || data.length > 20e6) throw new Error('BAD_DATA');
  if (target.kind === 'win') {
    if (!(await printerNames(ev)).some((p) => p.name === target.name)) throw new Error('NO_PRINTER');
    const code = await spooler.sendRaw(target.name, data);
    if (code !== 0) throw new Error(`WIN_${code}`);
  } else if (target.kind === 'net') {
    await devices.sendNet(String(target.host), Number(target.port) || 9100, data);
  } else if (target.kind === 'com') {
    if (!isCom(target.path) || !isBaud(target.baud || 9600)) throw new Error('BAD_PORT');
    await devices.writePort(target.path, target.baud || 9600, data);
  } else throw new Error('BAD_TARGET');
}));
ipcMain.handle('net:scan', () => answer(() => devices.scanNet()));
ipcMain.handle('net:ips', () => devices.ownIps());
ipcMain.handle('com:list', () => answer(() => devices.listPorts()));
ipcMain.handle('scale:start', (ev, o) => answer(async () => {
  if (!isCom(o.path) || !isBaud(o.baud)) throw new Error('BAD_PORT');
  const wc = ev.sender;
  const tell = (what, x) => { if (!wc.isDestroyed()) wc.send(what, x); };
  await devices.startReading(o.path, o.baud, String(o.poll || '').slice(0, 16), (text) => tell('scale:text', text), () => tell('scale:end'));
}));
ipcMain.handle('scale:stop', () => answer(() => devices.stopReading()));

ipcMain.handle('display:info', () => ({ count: screens.count() }));
ipcMain.handle('display:show', () => screens.show());
ipcMain.handle('display:hide', () => { screens.hide(); });
ipcMain.handle('display:extend', () => answer(async () => {
  const code = await spooler.extendScreens();
  if (code !== 0) throw new Error(`WIN_${code}`);
  await new Promise((r) => setTimeout(r, 1500)); // ويندوز يرتّب الشاشات
  return screens.count();
}));
// بعد الفصل قد يرسل ويندوز اللمس إلى الشاشة الأخرى. أداة ويندوز نفسها (زر Setup في «إعدادات الكمبيوتر اللوحي») تسأل أي شاشة هي شاشة اللمس.
// اختصار (.lnk) لأن openPath لا يمرّر معاملات، وهو يطلب إذن المسؤول إن لزم. ينتهي الطلب حين تُغلق الأداة.
let touchTool = null;
ipcMain.handle('display:touch', () => answer(() => (touchTool ||= fixTouch().finally(() => { touchTool = null; }))));
async function fixTouch() {
  const exe = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'MultiDigiMon.exe');
  if (process.platform !== 'win32' || !fs.existsSync(exe)) throw new Error('NO_TOOL');
  const link = path.join(app.getPath('userData'), 'touch.lnk');
  if (!shell.writeShortcutLink(link, { target: exe, args: '-touch' })) throw new Error('NO_TOOL');
  const wasOn = screens.isOn();
  screens.hide(); // حتى لا تغطي شاشة الزبون سؤال ويندوز
  try {
    if (await shell.openPath(link)) throw new Error('DENIED');
    const running = () => new Promise((r) => { execFile('tasklist.exe', ['/NH', '/FI', 'IMAGENAME eq MultiDigiMon.exe'], { windowsHide: true }, (e, out) => r(!e && /MultiDigiMon/i.test(out))); });
    const until = Date.now() + 180000;
    let asked = false;
    for (;;) {
      await new Promise((r) => setTimeout(r, 1000));
      if (Date.now() > until || !(await running())) break;
      asked = true;
    }
    if (!asked) throw new Error('NOT_ASKED'); // أُغلقت قبل أن يلمس أحد شيئًا: ويندوز لا يرى شاشة لمس
  } finally { if (wasOn) screens.show(); }
}

/* ---------- البرنامج كجهاز كاشير: يفتح مع ويندوز، وملء الشاشة ---------- */
const windowPrefs = () => path.join(app.getPath('userData'), 'window.json');
const readWindowPrefs = () => { try { return JSON.parse(fs.readFileSync(windowPrefs(), 'utf8')); } catch (e) { return {}; } };
const kiosk = () => ({ startup: app.getLoginItemSettings().openAtLogin, full: !!readWindowPrefs().full });
ipcMain.handle('kiosk:get', kiosk);
ipcMain.handle('kiosk:set', (ev, patch) => {
  if (typeof patch.startup === 'boolean' && app.isPackaged) app.setLoginItemSettings({ openAtLogin: patch.startup });
  if (typeof patch.full === 'boolean') {
    fs.writeFileSync(windowPrefs(), JSON.stringify({ ...readWindowPrefs(), full: patch.full }));
    const w = BrowserWindow.fromWebContents(ev.sender);
    if (w) w.setFullScreen(patch.full);
  }
  return kiosk();
});

// فحص بعد البناء: هل تُحمَّل مكتبة المنافذ داخل النسخة المثبّتة؟ يخرج بـ 0 أو 3 (desktop/test/smoke.mjs)
const checkOnly = app.commandLine.hasSwitch('check-devices');

function createWindow() {
  const win = new BrowserWindow({
    width: 1280,
    height: 800,
    minWidth: 420,
    minHeight: 600,
    title: 'دفترة كاشير',
    backgroundColor: '#f3f2f2',
    icon: path.join(__dirname, 'build', 'icon.png'),
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      devTools: !app.isPackaged,
      spellcheck: false,
    },
  });
  mainWindow = win;
  win.on('closed', () => { mainWindow = null; });
  win.maximize();
  if (readWindowPrefs().full) win.setFullScreen(true);

  // الروابط الخارجية (واتساب) تُفتح في المتصفح أو تطبيق واتساب، والنافذة لا تغادر التطبيق
  const external = (url) => /^(https?|mailto|tel|whatsapp):/i.test(url);
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (external(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (ev, url) => {
    if (url.startsWith(ORIGIN)) return;
    ev.preventDefault();
    if (external(url)) shell.openExternal(url);
  });
  // الكاميرا لمسح رمز وصل جهازين بلا إنترنت فقط (صفحاتنا وحدها، وبلا ميكروفون). لا إذن آخر
  win.webContents.session.setPermissionRequestHandler((wc, perm, cb, d) => cb(perm === 'clipboard-sanitized-write'
    || (perm === 'media' && wc.getURL().startsWith(ORIGIN) && Array.isArray(d?.mediaTypes) && d.mediaTypes.length > 0 && d.mediaTypes.every((t) => t === 'video'))));

  screens.init(win, ORIGIN + '/display.html', { devTools: !app.isPackaged });
  win.loadURL(ORIGIN + '/index.html');
}

let screens = null;
app.whenReady().then(async () => {
  if (checkOnly) { try { console.log(JSON.stringify(await devices.listPorts())); app.exit(0); } catch (e) { console.error(e); app.exit(3); } return; }
  screens = require('./screens.js'); // electron.screen لا يعمل قبل ready
  Menu.setApplicationMenu(null);
  // يقدّم ملفات www فقط، ولا يخرج منها أبدًا
  protocol.handle('app', (req) => {
    const rel = decodeURIComponent(new URL(req.url).pathname).replace(/^\/+/, '') || 'index.html';
    const file = path.normalize(path.join(WWW, rel));
    if (!file.startsWith(WWW + path.sep)) return new Response('not found', { status: 404 });
    return net.fetch(pathToFileURL(file).toString());
  });
  createWindow();
});

app.on('window-all-closed', () => app.quit());
