// شاشة الزبون: نافذة ثانية بلا إطار تملأ الشاشة الأخرى (display.html)، ولا تأخذ لوحة المفاتيح ولا القارئ من البائع.
// ما يظهر فيها ترسله صفحة التطبيق عبر BroadcastChannel (src/core/display.js): أصناف ومبالغ فقط.
'use strict';

const { BrowserWindow, screen } = require('electron');

let win = null;
let wanted = false;
let owner = null;
let url = null;
let extra = {};

/** أول شاشة غير التي عليها نافذة البائع. */
function other() {
  const all = screen.getAllDisplays();
  if (all.length < 2 || !owner || owner.isDestroyed()) return null;
  const mine = screen.getDisplayMatching(owner.getBounds()).id;
  return all.find((d) => d.id !== mine) || null;
}

function place() {
  const d = wanted ? other() : null;
  if (!d) { if (win && !win.isDestroyed()) win.destroy(); win = null; return false; }
  if (!win || win.isDestroyed()) {
    win = new BrowserWindow({
      ...d.bounds, show: false, frame: false, focusable: false, skipTaskbar: true, movable: false, backgroundColor: '#0e7a51', title: 'شاشة الزبون',
      webPreferences: { contextIsolation: true, sandbox: true, nodeIntegration: false, spellcheck: false, ...extra },
    });
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    win.webContents.on('will-navigate', (ev) => ev.preventDefault());
    win.setMenuBarVisibility(false);
    win.loadURL(url);
    win.once('ready-to-show', () => { if (win && !win.isDestroyed()) { win.showInactive(); win.setBounds(d.bounds); win.setFullScreen(true); } });
  } else if (JSON.stringify(win.getBounds()) !== JSON.stringify(d.bounds)) { win.setFullScreen(false); win.setBounds(d.bounds); win.setFullScreen(true); }
  return true;
}

function init(mainWindow, displayUrl, webPreferences) {
  owner = mainWindow;
  url = displayUrl;
  extra = webPreferences;
  // إغلاق نافذة البائع يغلق شاشة الزبون معها (وإلا بقي البرنامج يعمل بلا نافذة ظاهرة)
  owner.on('closed', () => { wanted = false; owner = null; if (win && !win.isDestroyed()) win.destroy(); });
  // وُصلت شاشة أو فُصلت أو تغيّرت دقتها وهو يعمل
  let t = null;
  const again = () => { clearTimeout(t); t = setTimeout(() => { if (wanted) place(); }, 600); };
  for (const ev of ['display-added', 'display-removed', 'display-metrics-changed']) screen.on(ev, again);
}

const count = () => screen.getAllDisplays().length;
function show() { wanted = true; return place(); }
function hide() { wanted = false; place(); }

const isOn = () => wanted;

module.exports = { init, count, show, hide, isOn };
