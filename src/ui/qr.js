// رمز QR بلا إنترنت: المكتبة مضمَّنة في التطبيق (vendor/qrcode.js) وتُحمَّل عند أول استعمال.
// منها: مصفوفة الخانات (للرسم على canvas في الفاتورة) و SVG (للعرض على الشاشة).

export function loadQr() {
  return new Promise((resolve, reject) => {
    if (globalThis.qrcode) { resolve(globalThis.qrcode); return; }
    const s = document.createElement('script');
    s.src = 'vendor/qrcode.js'; s.onload = () => resolve(globalThis.qrcode); s.onerror = reject;
    document.head.append(s);
  });
}

/** مصفوفة الرمز: { n, dark(r, c) }. مستوى تصحيح الخطأ M. */
export function qrMatrix(make, text) {
  const qr = make(0, 'M');
  qr.addData(text);
  qr.make();
  return { n: qr.getModuleCount(), dark: (r, c) => qr.isDark(r, c) };
}

/** رمز QR بصيغة SVG: مربعات سوداء على أبيض، وهامش هادئ 4 خانات. */
export function qrSvg(make, text, label = 'رمز QR') {
  const { n, dark } = qrMatrix(make, text);
  const q = 4;
  let d = '';
  for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) if (dark(r, c)) d += `M${c + q} ${r + q}h1v1h-1z`;
  const size = n + q * 2;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${size} ${size}" shape-rendering="crispEdges" role="img" aria-label="${label}"><rect width="${size}" height="${size}" fill="#fff"/><path d="${d}" fill="#000"/></svg>`;
}
