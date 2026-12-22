// درج النقد على ويندوز: الدرج موصول بطابعة الفواتير (منفذ DK)، والطابعة تفتحه حين يصلها أمر ESC p.
// نافذة الطباعة لا ترسل أوامر خام، فنرسلها إلى طابور الطابعة مباشرة (winspool, RAW) عبر PowerShell — بلا مكتبات أصلية.
// العملية تبقى مفتوحة: أول أمر يأخذ ثواني (تجميع Add-Type) وما بعده فوري. تنتهي وحدها حين يُغلق البرنامج.
'use strict';

const { spawn } = require('node:child_process');
const path = require('node:path');

// ESC p m t1 t2 — نبضة 50 ملث على السلكين (m=0 ثم m=1): الأدراج تختلف في أيهما تستعمل، والآخر بلا أثر
const KICK = Object.freeze([0x1b, 0x70, 0x00, 0x19, 0xfa, 0x1b, 0x70, 0x01, 0x19, 0xfa]);

// بلا علامة ' داخل كود C# (هو نص PowerShell بين علامتين). XPS_PASS: بديل RAW لتعريفات ويندوز الحديثة (v4).
const CSHARP = `
using System;
using System.Runtime.InteropServices;
public static class CashDrawer {
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
  public class DocInfo { public string Name; public string Output; public string Type; }
  [DllImport("winspool.drv", CharSet = CharSet.Unicode, SetLastError = true)]
  static extern bool OpenPrinterW(string name, out IntPtr h, IntPtr defaults);
  [DllImport("winspool.drv", SetLastError = true)] static extern bool ClosePrinter(IntPtr h);
  [DllImport("winspool.drv", CharSet = CharSet.Unicode, SetLastError = true)]
  static extern int StartDocPrinterW(IntPtr h, int level, [In] DocInfo info);
  [DllImport("winspool.drv", SetLastError = true)] static extern bool EndDocPrinter(IntPtr h);
  [DllImport("winspool.drv", SetLastError = true)] static extern bool StartPagePrinter(IntPtr h);
  [DllImport("winspool.drv", SetLastError = true)] static extern bool EndPagePrinter(IntPtr h);
  [DllImport("winspool.drv", SetLastError = true)]
  static extern bool WritePrinter(IntPtr h, byte[] data, int count, out int written);
  public static int Send(string printer, byte[] data) {
    IntPtr h;
    if (!OpenPrinterW(printer, out h, IntPtr.Zero)) return Marshal.GetLastWin32Error();
    try {
      int job = 0, err = 0;
      foreach (string type in new string[] { "RAW", "XPS_PASS" }) {
        DocInfo d = new DocInfo(); d.Name = "Cash drawer"; d.Type = type;
        job = StartDocPrinterW(h, 1, d);
        if (job != 0) break;
        err = Marshal.GetLastWin32Error();
      }
      if (job == 0) return err == 0 ? -1 : err;
      int written = 0;
      bool ok = StartPagePrinter(h) && WritePrinter(h, data, data.Length, out written);
      err = ok ? 0 : Marshal.GetLastWin32Error();
      EndPagePrinter(h);
      EndDocPrinter(h);
      if (ok && written == data.Length) return 0;
      return err == 0 ? -1 : err;
    } finally { ClosePrinter(h); }
  }
}`;

// اسم الطابعة يصل base64 في سطر من stdin ولا يدخل نص الأمر أبدًا
const SCRIPT = `
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition '${CSHARP}'
[Console]::Out.WriteLine('READY')
while ($null -ne ($line = [Console]::In.ReadLine())) {
  try {
    $name = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($line))
    [Console]::Out.WriteLine('R ' + [CashDrawer]::Send($name, [byte[]](${KICK.join(',')})))
  } catch { [Console]::Out.WriteLine('R -1') }
}`;

// InputFormat None: بدونه ينتظر PowerShell إغلاق stdin قبل أن ينفّذ الأمر
const ARGS = ['-NoLogo', '-NoProfile', '-NonInteractive', '-InputFormat', 'None', '-Command', SCRIPT];

let helper = null; // { child, ready, next(ms), stop() }

function start() {
  const exe = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const child = spawn(exe, ARGS, { windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] });
  const lines = [];
  const waiting = [];
  let dead = false;
  let buf = '';
  const self = { child };
  const die = () => {
    dead = true;
    if (helper === self) helper = null;
    for (const w of waiting.splice(0)) w.reject(new Error('DRAWER_HELPER'));
  };
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (s) => {
    buf += s;
    const parts = buf.split(/\r?\n/);
    buf = parts.pop();
    for (const l of parts) { const w = waiting.shift(); if (w) w.resolve(l); else lines.push(l); }
  });
  child.stdin.on('error', die);
  child.on('error', die);
  child.on('exit', die);
  self.next = (ms) => new Promise((resolve, reject) => {
    if (lines.length) { resolve(lines.shift()); return; }
    if (dead) { reject(new Error('DRAWER_HELPER')); return; }
    const t = setTimeout(() => { child.kill(); die(); }, ms);
    waiting.push({ resolve: (l) => { clearTimeout(t); resolve(l); }, reject: (e) => { clearTimeout(t); reject(e); } });
  });
  self.ready = self.next(30000).then((l) => { if (l !== 'READY') { child.kill(); throw new Error('DRAWER_HELPER'); } });
  self.ready.catch(() => {}); // يصل الخطأ إلى من يطلب الفتح
  return self;
}

/** يجهّز العملية مسبقًا (عند فتح شاشة البيع) حتى يفتح الدرج فورًا مع أول بيع. */
function warmDrawer() {
  if (process.platform === 'win32' && !helper) helper = start();
}

let queue = Promise.resolve();

/** يرسل أمر الفتح إلى طابعة ويندوز بهذا الاسم. يرجع 0، أو رقم خطأ ويندوز، أو -1. واحدًا بعد آخر. */
function openDrawer(printerName) {
  const run = async () => {
    if (process.platform !== 'win32') throw new Error('DRAWER_HELPER');
    warmDrawer();
    const p = helper;
    await p.ready;
    p.child.stdin.write(Buffer.from(printerName, 'utf8').toString('base64') + '\n');
    const m = /^R (-?\d+)$/.exec(await p.next(10000));
    return m ? Number(m[1]) : -1;
  };
  const r = queue.then(run);
  queue = r.catch(() => {});
  return r;
}

module.exports = { KICK, SCRIPT, ARGS, warmDrawer, openDrawer };
