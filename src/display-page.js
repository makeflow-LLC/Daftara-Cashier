// صفحة شاشة الزبون (display.html): ترسم الحالة التي تصلها ولا تعرف شيئًا غيرها. سكربت عادي لا وحدة ES:
// أندرويد يفتح الصفحة من file:///android_asset حيث لا تُحمَّل الوحدات، ويستدعي cashierDisplay(json) مباشرة.
(function () {
  'use strict';
  var $ = function (id) { return document.getElementById(id); };
  function el(tag, cls, text) {
    var n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text !== undefined && text !== null) n.textContent = text; // نص دائمًا: أسماء الأصناف لا تُقرأ HTML
    return n;
  }
  function num(tag, cls, text) { var n = el(tag, cls); var b = el('bdi', 'num', text); b.dir = 'ltr'; n.append(b); return n; }
  function big(label, value, cls) { var d = el('div', 'big ' + (cls || '')); d.append(el('span', 'big-label', label), num('strong', 'big-value', value)); return d; }

  var idleTimer = null;
  function show(s) {
    clearTimeout(idleTimer);
    document.body.dataset.kind = s.kind;
    $('shop').textContent = s.shop.name;
    $('logo').hidden = !s.shop.logo;
    if (s.shop.logo && $('logo').src !== s.shop.logo) $('logo').src = s.shop.logo;
    var main = $('main');
    main.textContent = '';
    if (s.kind === 'cart') {
      var list = el('div', 'lines');
      s.lines.forEach(function (l, i) {
        var row = el('div', 'line' + (i === s.lines.length - 1 ? ' last' : ''));
        row.append(el('span', 'line-name', l.name), num('span', 'line-calc', l.calc), num('span', 'line-total', l.total));
        list.append(row);
      });
      var foot = el('div', 'foot');
      if (s.discount) { var d = el('div', 'discount', 'وفّرت '); d.append(num('span', '', s.discount)); foot.append(d); }
      foot.append(big('المجموع', s.total));
      main.append(list, foot);
      list.scrollTop = list.scrollHeight; // آخر صنف ظاهر دائمًا
    } else if (s.kind === 'pay') {
      main.append(big('المطلوب', s.total, 'only'));
    } else if (s.kind === 'qr') {
      var qr = el('div', 'qr');
      var box = el('div', 'qr-box');
      if (s.svg) { var img = new Image(); img.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(s.svg); img.alt = ''; box.append(img); }
      var side = el('div', 'qr-side');
      side.append(big('المبلغ', s.amount || ''), el('p', '', s.svg ? 'امسح الرمز بكاميرا جوالك للدفع بـ' + s.wallet : 'حوّل من تطبيق ' + s.wallet + ' إلى الرقم'));
      if (s.number) side.append(num('p', 'qr-number', s.number));
      if (s.svg) qr.append(box);
      qr.append(side);
      main.append(qr);
    } else if (s.kind === 'done') {
      main.append(el('div', 'tick', '✓'), big('المجموع', s.total));
      if (s.paid) main.append(big('المدفوع', s.paid, 'sub'));
      if (s.change) main.append(big('الباقي لك', s.change, 'change'));
      main.append(el('p', 'thanks', 'شكرًا لزيارتكم'));
      idleTimer = setTimeout(function () { show({ kind: 'idle', shop: s.shop }); }, 20000);
    } else {
      main.append(el('p', 'welcome', 'أهلًا وسهلًا بكم'));
    }
  }
  window.cashierDisplay = function (json) { show(typeof json === 'string' ? JSON.parse(json) : json); };
  // ?preview: معاينة داخل الإعدادات، تعرض مثالًا ولا تتبع البيع
  if (typeof BroadcastChannel === 'function' && location.search !== '?preview') {
    var ch = new BroadcastChannel('cashier-display');
    ch.onmessage = function (e) { if (e.data && e.data.kind) show(e.data); };
    ch.postMessage('hello');
  }
})();
