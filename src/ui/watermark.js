// شعار المحل كعلامة شفافة فوق خلفية ملوّنة: تُزال خلفيته السادة (الأبيض غالبًا) وتُفتَّح ألوانه ليظهر أي شعار بلا مربع حوله.
const done = new Map(); // عنوان الشعار ← الصورة الناتجة
const SIZE = 320;

/** بكسلات RGBA (تُعدَّل في مكانها). خلفية سادة = الزوايا الأربع معتمة ومتقاربة اللون؛ وإلا تبقى الصورة بخلفيتها. */
export function lighten(d, w, hgt) {
  const at = (x, y) => { const i = (y * w + x) * 4; return [d[i], d[i + 1], d[i + 2], d[i + 3]]; };
  const corners = [at(1, 1), at(w - 2, 1), at(1, hgt - 2), at(w - 2, hgt - 2)];
  const gap = (a, b) => Math.max(Math.abs(a[0] - b[0]), Math.abs(a[1] - b[1]), Math.abs(a[2] - b[2]));
  const bg = corners.every((c) => c[3] > 200 && gap(c, corners[0]) < 24) ? corners[0] : null;
  for (let i = 0; i < d.length; i += 4) {
    if (bg) d[i + 3] = Math.round(d[i + 3] * Math.min(1, Math.max(0, (gap([d[i], d[i + 1], d[i + 2]], bg) - 14) / 60)));
    for (let k = 0; k < 3; k += 1) d[i + k] = Math.round(d[i + k] * 0.25 + 255 * 0.75);
  }
  return !!bg;
}

/** عنوان صورة جاهزة للعرض، أو null إن تعذّرت القراءة. */
export async function watermark(url) {
  if (done.has(url)) return done.get(url);
  try {
    const img = new Image();
    await new Promise((res, rej) => { img.onload = res; img.onerror = rej; img.src = url; });
    const k = Math.min(1, SIZE / Math.max(img.naturalWidth, img.naturalHeight));
    const c = document.createElement('canvas');
    c.width = Math.max(4, Math.round(img.naturalWidth * k)); c.height = Math.max(4, Math.round(img.naturalHeight * k));
    const g = c.getContext('2d');
    g.drawImage(img, 0, 0, c.width, c.height);
    const px = g.getImageData(0, 0, c.width, c.height);
    lighten(px.data, c.width, c.height);
    g.putImageData(px, 0, 0);
    const out = c.toDataURL('image/png');
    done.clear(); done.set(url, out);
    return out;
  } catch { return null; }
}
