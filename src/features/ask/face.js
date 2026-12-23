// وجه «محاسبك الافتراضي»: فاتورة تبتسم وقلم خلف أذنها. رسم واحد في الفقاعة والرئيسية والمحادثة، فيُعرف من نظرة.
// العينان ترمشان (styles/app.css: .coach-face)، وتتوقفان لمن أوقف الحركة في جهازه.
import { h } from '../../ui/dom.js';

const SVG = `<svg viewBox="0 0 48 48" width="100%" height="100%" aria-hidden="true">
<path d="M12 9.5A3.5 3.5 0 0 1 15.5 6h17A3.5 3.5 0 0 1 36 9.5V39l-4-3-4 3-4-3-4 3-4-3-4 3Z" fill="#fff"/>
<path d="M17 12.5h14" stroke="#c9e8d8" stroke-width="2.4" stroke-linecap="round"/>
<g class="cf-eyes" fill="#0b3f45"><circle cx="19.5" cy="20.5" r="2.3"/><circle cx="28.5" cy="20.5" r="2.3"/></g>
<g fill="none" stroke="#0b3f45" stroke-width="1.5"><circle cx="19.5" cy="20.5" r="4.2"/><circle cx="28.5" cy="20.5" r="4.2"/></g>
<path d="M19 28c1.4 1.9 3 2.8 5 2.8s3.6-.9 5-2.8" fill="none" stroke="#0b3f45" stroke-width="2.2" stroke-linecap="round"/>
<g transform="rotate(24 38 14)"><path d="M36 5h4.5v14l-2.25 4L36 19Z" fill="#f0a020"/><path d="M36 19h4.5l-2.25 4Z" fill="#ffe3b0"/><path d="M36 5h4.5v2.6H36Z" fill="#d82071"/></g>
</svg>`;

/** size بالبكسل. cls: صنف إضافي. */
export function coachFace(size = 44, cls = '') {
  return h('span', { class: `coach-face ${cls}`.trim(), 'aria-hidden': 'true', style: { width: `${size}px`, height: `${size}px` }, html: SVG });
}
