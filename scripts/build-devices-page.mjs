// صفحة «أجهزة الكاشير» في الموقع (site/devices/index.html) من مواضيع الدليل نفسها داخل التطبيق،
// فيبقى الشرح واحدًا. بعد تعديل قسم devices في src/domain/guide.js:  npm run guide:site
// الصور تُرفع مع نسخة الويب في ../app/guide/ فلا تُكرَّر هنا.
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { resolve, dirname } from 'node:path';
import { topicsOf, SHOT_CAPTIONS } from '../src/domain/guide.js';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

// أبعاد WebP من رأس الملف: تحجز المتصفحات مكان الصورة قبل وصولها
function webpSize(file) {
  const b = readFileSync(file), kind = b.toString('latin1', 12, 16);
  if (kind === 'VP8 ') return [b.readUInt16LE(26) & 0x3fff, b.readUInt16LE(28) & 0x3fff];
  if (kind === 'VP8L') { const n = b.readUInt32LE(21); return [(n & 0x3fff) + 1, ((n >> 14) & 0x3fff) + 1]; }
  return [1 + b.readUIntLE(24, 3), 1 + b.readUIntLE(27, 3)];
}

export function devicesPage() {
  const guide = readFileSync(resolve(root, 'site/guide/index.html'), 'utf8');
  const style = guide.match(/<style>([\s\S]*?)<\/style>/)[1].trim();
  const wa = guide.match(/<a class="wa"[^\n]*<\/a>/)[0], footer = guide.match(/<footer>[^\n]*<\/footer>/)[0];
  const fig = (name) => {
    const [w, h] = webpSize(resolve(root, `guide/${name}.webp`)), art = name.startsWith('hw-'), width = art ? 640 : 270;
    return `<figure${art ? ' class="art"' : ''}><img src="../app/guide/${name}.webp" alt="${esc(SHOT_CAPTIONS[name])}" width="${width}" height="${Math.round(h * width / w)}" loading="lazy"><figcaption>${esc(SHOT_CAPTIONS[name])}</figcaption></figure>`;
  };
  const topics = topicsOf('devices');
  const section = (t) => `<section id="${t.id}">
<h2>${esc(t.title)}</h2>
<div class="lead"><p>${esc(t.why)}</p></div>
<div class="step">
${t.shots.map(fig).join('\n')}
<ol>
${t.steps.map((s, i) => `<li>${esc(s)}${(t.pics || []).filter(([n]) => n === i + 1).map(([, name]) => `\n${fig(name)}`).join('')}</li>`).join('\n')}
</ol>
${t.tips.length ? `<div class="tips"><b>نصائح</b><ul>\n${t.tips.map((x) => `<li>${esc(x)}</li>`).join('\n')}\n</ul></div>` : ''}
</div>
</section>`;
  return `<!DOCTYPE html>
<html lang="ar" dir="rtl">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<title>أجهزة الكاشير مع دفترة: دليل التوصيل بالصور</title>
<meta name="description" content="كيف توصل طابعة الفواتير ودرج النقد وقارئ الباركود وشاشة الزبون والميزان وطابعة الملصقات بدفترة كاشير، بالصور خطوة بخطوة.">
<meta name="theme-color" content="#0e7a51">
<link rel="icon" href="../icon.svg" type="image/svg+xml">
<!-- يولَّد من src/domain/guide.js: npm run guide:site. لا تعدّله هنا -->
<style>
${style}
figure.art img{width:640px;border-radius:16px;box-shadow:none}
.tips{margin-top:14px;padding:12px 16px;border-radius:14px;background:var(--brand-soft)}
.tips ul{margin:4px 0 0}
</style>
</head>
<body>
<header>
  <img src="../icon.svg" alt="">
  <h1>أجهزة الكاشير</h1>
  <p>عندك أجهزة أو تنوي شراءها؟ هنا أين يوصل كل سلك، وكيف تجرّب كل جهاز.</p>
  <a class="dl" href="../">تنزيل التطبيق</a>
</header>
<nav aria-label="الأجهزة"><div>
${topics.map((t) => `<a href="#${t.id}">${esc(t.title)}</a>`).join('\n')}
</div></nav>
<main>
${topics.map(section).join('\n')}
  ${wa}
</main>
${footer.replace('<a href="../">صفحة التنزيل</a>', '<a href="../">صفحة التنزيل</a> · <a href="../guide/">دليل الاستخدام</a>')}
</body>
</html>
`;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  mkdirSync(resolve(root, 'site/devices'), { recursive: true });
  writeFileSync(resolve(root, 'site/devices/index.html'), devicesPage());
  console.log('site/devices/index.html');
}
