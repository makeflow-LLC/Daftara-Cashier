// أي محل مفتوح على هذا الجهاز، ومفاتيح التخزين الصغير (localStorage) التي تخصه وحده. منطق المحلات في core/shops.js.
import { MAIN_DB, SHOPS_KEY, parseRegistry } from '../domain/shops.js';

export const readShops = (storage) => { try { return parseRegistry(storage.getItem(SHOPS_KEY)); } catch { return parseRegistry(null); } };
export const writeShops = (storage, reg) => { try { storage.setItem(SHOPS_KEY, JSON.stringify(reg)); } catch { /* وضع خاص: المحل الأول وحده */ } };

/** أي قاعدة تُفتح الآن (قبل فتح أي شيء). */
export const activeDb = (storage = globalThis.localStorage) => readShops(storage).active;
/** مفتاح تخزين يخص المحل المفتوح وحده (تذكير اليوم، آخر ما بُحث عنه…). المحل الأول بمفتاحه القديم. */
export const shopKey = (key, db = activeDb()) => (db === MAIN_DB ? key : `${key}:${db}`);
