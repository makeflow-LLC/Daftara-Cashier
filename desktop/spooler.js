// الطباعة المباشرة على ويندوز: يرسل أوامر خام (فاتورة ESC/POS، ملصق، فتح الدرج) إلى طابور الطابعة مباشرة
// (winspool, RAW) عبر PowerShell — بلا مكتبات أصلية وبلا نافذة طباعة. ومعها فصل الشاشتين (Extend) لشاشة الزبون.
// العملية تبقى مفتوحة: أول أمر يأخذ ثواني (تجميع Add-Type) وما بعده فوري. تنتهي وحدها حين يُغلق البرنامج.
'use strict';

const { spawn } = require('node:child_process');
const path = require('node:path');

// بلا علامة ' داخل كود C# (هو نص PowerShell بين علامتين). XPS_PASS: بديل RAW لتعريفات ويندوز الحديثة (v4).
const CSHARP = `
using System;
using System.Runtime.InteropServices;
public static class CashierDevices {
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
  [DllImport("user32.dll")]
  static extern int SetDisplayConfig(uint paths, IntPtr path, uint modes, IntPtr mode, uint flags);
  public static int Extend() { return SetDisplayConfig(0, IntPtr.Zero, 0, IntPtr.Zero, 0x80 | 0x4); }
  public static int Send(string printer, byte[] data) {
    IntPtr h;
    if (!OpenPrinterW(printer, out h, IntPtr.Zero)) return Marshal.GetLastWin32Error();
    try {
      int job = 0, err = 0;
      foreach (string type in new string[] { "RAW", "XPS_PASS" }) {
        DocInfo d = new DocInfo(); d.Name = "Daftara Cashier"; d.Type = type;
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

// كل أمر سطر من stdin: «P اسم بيانات» (base64) أو «X» لفصل الشاشتين. لا شيء منها يدخل نص الأمر أبدًا
const SCRIPT = `
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition '${CSHARP}'
[Console]::Out.WriteLine('READY')
while ($null -ne ($line = [Console]::In.ReadLine())) {
  try {
    $p = $line.Split(' ')
    if ($p[0] -eq 'X') { $r = [CashierDevices]::Extend() }
    else { $r = [CashierDevices]::Send([Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($p[1])), [Convert]::FromBase64String($p[2])) }
    [Console]::Out.WriteLine('R ' + $r)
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
    for (const w of waiting.splice(0)) w.reject(new Error('SPOOL_HELPER'));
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
    if (dead) { reject(new Error('SPOOL_HELPER')); return; }
    const t = setTimeout(() => { child.kill(); die(); }, ms);
    waiting.push({ resolve: (l) => { clearTimeout(t); resolve(l); }, reject: (e) => { clearTimeout(t); reject(e); } });
  });
  self.ready = self.next(30000).then((l) => { if (l !== 'READY') { child.kill(); throw new Error('SPOOL_HELPER'); } });
  self.ready.catch(() => {}); // يصل الخطأ إلى من يطلب الفتح
  return self;
}

/** يجهّز العملية مسبقًا (عند فتح شاشة البيع) حتى تصل أول فاتورة ويفتح الدرج فورًا. */
function warm() {
  if (process.platform === 'win32' && !helper) helper = start();
}

let queue = Promise.resolve();

/** أمر واحد بعد آخر. يرجع 0، أو رقم خطأ ويندوز، أو -1. */
function command(line) {
  const run = async () => {
    if (process.platform !== 'win32') throw new Error('SPOOL_HELPER');
    warm();
    const p = helper;
    await p.ready;
    p.child.stdin.write(line + '\n');
    const m = /^R (-?\d+)$/.exec(await p.next(20000));
    return m ? Number(m[1]) : -1;
  };
  const r = queue.then(run);
  queue = r.catch(() => {});
  return r;
}

const b64 = (s) => Buffer.from(s, 'utf8').toString('base64');
const line = (printerName, data) => `P ${b64(printerName)} ${data.toString('base64')}`;

/** يرسل بايتات خامًا إلى طابعة ويندوز بهذا الاسم. data: Buffer. */
const sendRaw = (printerName, data) => command(line(printerName, data));
/** يجعل الشاشة الثانية شاشة مستقلة بدل نسخة من الأولى (Win+P ← Extend). */
const extendScreens = () => command('X');

module.exports = { SCRIPT, ARGS, line, warm, sendRaw, extendScreens };
