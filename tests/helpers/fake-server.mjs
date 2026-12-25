// خادم Supabase مزيّف في الذاكرة يحاكي ما يفعله المخطط الحقيقي (supabase/migrations):
// server_seq متزايد، آخر تعديل يفوز، الإضافة فقط، cashier_shop_heads، العضوية، وحروف الأجهزة.
// يرجع الأوقات بصيغة Postgres (+00:00) كما يفعل الخادم الحقيقي.
import { HttpError } from '../../src/sync/supabase.js';
import { TABLES } from '../../src/sync/tables.js';
import { shopNumbers } from '../../src/domain/shops.js';

const MODE = Object.fromEntries(TABLES.map((t) => [t.remote, t.mode]));

function pgTime(iso) {
  return typeof iso === 'string' && iso.endsWith('Z') ? iso.replace(/\.000Z$|Z$/, '+00:00') : iso;
}

export function createFakeServer() {
  const tables = new Map();
  const members = new Map(); // shopId → Set(userId)
  const devices = new Map(); // shopId → Map(deviceId → prefix)
  const heads = new Map();   // shopId → {table: seq}
  const group = { root: new Map(), access: new Set(), tokens: new Map() };
  const shared = { rows: [], partners: new Map(), since: null };
  const accounts = new Map(); // phone → {shop, pass, fails}
  let seq = 0;
  let users = 0;
  const server = { offline: false, reject: null, frozen: new Set(), old: false, otp: false, sms: [], requests: 0, tables, members, shared };

  function tbl(name) {
    if (!tables.has(name)) tables.set(name, new Map());
    return tables.get(name);
  }
  function guard(path) {
    server.requests++;
    if (server.offline) throw new HttpError(0, 'Failed to fetch', path);
  }
  function isMember(shopId, uid) {
    return !!members.get(shopId)?.has(uid);
  }
  function stamp(name, row) {
    row.server_seq = ++seq;
    row.server_at = new Date().toISOString();
    const h = heads.get(row.shop_id) || {};
    h[name] = row.server_seq;
    heads.set(row.shop_id, h);
  }

  server.api = function apiFor(sessionRef = { current: null }) {
    const auth = {
      async getSession() { return sessionRef.current; },
      async signInAnonymously() {
        guard('signup');
        sessionRef.current = { access_token: 't', user_id: `user-${++users}`, anonymous: true };
        return sessionRef.current;
      },
      async userId() { return sessionRef.current?.user_id || null; },
      async signOut() { sessionRef.current = null; },
    };
    const uid = () => sessionRef.current?.user_id;
    const rest = {
      async upsert(name, rows, { ignoreDuplicates } = {}) {
        guard(name);
        const t = tbl(name);
        // تحقق كامل قبل أي كتابة (مثل معاملة Postgres واحدة)
        for (const r of rows) {
          if (!isMember(r.shop_id, uid())) throw new HttpError(403, { message: 'row-level security' }, name);
          const no = server.reject && server.reject(name, r); // true، أو جسم خطأ PostgREST بعينه
          if (no) throw new HttpError(400, typeof no === 'object' ? no : { message: 'check constraint' }, name);
          const ex = t.get(r.id);
          if (ex && ex.shop_id !== r.shop_id) throw new HttpError(403, { message: 'cannot move' }, name);
        }
        for (const r of rows) {
          const ex = t.get(r.id);
          const row = { ...r, created_at: pgTime(r.created_at), updated_at: pgTime(r.updated_at) };
          if (!('updated_at' in r)) delete row.updated_at;
          if (ex) {
            if (ignoreDuplicates || MODE[name] === 'append') continue;
            if (Date.parse(r.updated_at) < Date.parse(ex.updated_at)) continue;
          }
          stamp(name, row);
          t.set(r.id, row);
        }
        return null;
      },
      async select(name, params) {
        guard(name);
        const shopId = params.shop_id.replace(/^eq\./, '');
        if (!isMember(shopId, uid())) return [];
        if (name === 'cashier_shop_heads') return heads.has(shopId) ? [{ heads: { ...heads.get(shopId) } }] : [];
        const after = Number(String(params.server_seq || 'gt.0').replace(/^gt\./, ''));
        const ids = params.id ? new Set(params.id.replace(/^in\.\(|\)$/g, '').split(',')) : null;
        return [...tbl(name).values()]
          .filter((r) => r.shop_id === shopId && (ids ? ids.has(r.id) : r.server_seq > after))
          .sort((a, b) => a.server_seq - b.server_seq)
          .slice(0, Number(params.limit || 1000))
          .map((r) => JSON.parse(JSON.stringify(r)));
      },
      async rpc(fn, a) {
        guard(fn);
        if (fn === 'cashier_create_shop') {
          if (members.has(a.p_id)) {
            if (!isMember(a.p_id, uid())) throw new HttpError(403, { message: 'shop belongs to another account' }, fn);
          } else {
            members.set(a.p_id, new Set([uid()]));
            const row = { id: a.p_id, shop_id: a.p_id, name: a.p_name, shop_type: a.p_type, updated_at: '1970-01-01T00:00:00+00:00' };
            stamp('cashier_shops', row);
            tbl('cashier_shops').set(a.p_id, row);
          }
          return { shop_id: a.p_id, role: 'owner' };
        }
        if (fn === 'cashier_register_device') {
          if (!isMember(a.p_shop, uid())) throw new HttpError(403, { message: 'not a member' }, fn);
          const d = devices.get(a.p_shop) || new Map();
          devices.set(a.p_shop, d);
          if (d.has(a.p_device)) return d.get(a.p_device);
          // مثل cashier_devices (id primary key): رقم الجهاز مسجّل في محل واحد فقط
          for (const [shop, other] of devices) if (shop !== a.p_shop && other.has(a.p_device)) throw new HttpError(409, { code: '23505', message: 'duplicate key value violates unique constraint "cashier_devices_pkey"' }, fn);
          const used = new Set(d.values());
          let p = a.p_preferred && !used.has(a.p_preferred) ? a.p_preferred : null;
          for (let i = 0; !p; i++) { const c = String.fromCharCode(65 + i); if (!used.has(c)) p = c; }
          d.set(a.p_device, p);
          return p;
        }
        // الحساب (مثل 0004_accounts.sql، بلا تشفير هنا): رقم + كلمة سر ← عضوية في المحل
        if (fn === 'cashier_account_set') {
          if (!isMember(a.p_shop, uid())) throw new HttpError(403, { code: '42501', message: 'not the owner' }, fn);
          const other = accounts.get(a.p_phone);
          if (other && other.shop !== a.p_shop) throw new HttpError(409, { code: '23505', message: 'phone taken' }, fn);
          for (const [ph, acc] of accounts) if (acc.shop === a.p_shop) accounts.delete(ph);
          accounts.set(a.p_phone, { shop: a.p_shop, pass: a.p_password, fails: 0, verified: !!other?.verified });
          return { phone: a.p_phone };
        }
        if (fn === 'cashier_account_get') {
          if (!isMember(a.p_shop, uid())) return null;
          for (const [ph, acc] of accounts) if (acc.shop === a.p_shop) return server.old ? { phone: ph } : { phone: ph, verified: acc.verified, otp: server.otp };
          return null;
        }
        // رمز SMS (مثل 0024_phone_otp.sql): server.sms ما «أُرسل»، وserver.smsWait لمن طلب رمزًا قبل دقيقة
        if (/^cashier_(phone|reset)_/.test(fn)) {
          if (server.old) throw new HttpError(404, { code: 'PGRST202', message: 'no function' }, fn);
          const phone = a.p_phone || [...accounts].find(([, x]) => x.shop === a.p_shop)?.[0];
          const acc = accounts.get(phone);
          const kind = fn.startsWith('cashier_phone') ? 'verify' : 'reset';
          if (kind === 'verify' && !isMember(a.p_shop, uid())) throw new HttpError(403, { code: '42501', message: 'not the owner' }, fn);
          if (fn.endsWith('_send')) {
            if (!acc) return { ok: false, reason: 'unknown' };
            if (kind === 'verify' && acc.verified) return { ok: false, reason: 'done' };
            if (kind === 'reset' && !acc.verified) return { ok: false, reason: 'unverified' };
            if (!server.otp) return { ok: false, reason: 'off' };
            if (server.smsFail) return { ok: false, reason: server.smsFail, wait: 40 };
            acc.code = { kind, value: String(100000 + server.sms.length) };
            server.sms.push({ phone, code: acc.code.value });
            return { ok: true, wait: 60 };
          }
          if (!acc?.code || acc.code.kind !== kind) return { ok: false, reason: 'expired' };
          if (acc.code.value !== a.p_code) return { ok: false, reason: 'bad' };
          acc.code = null;
          if (kind === 'verify') acc.verified = true; else { acc.pass = a.p_password; acc.fails = 0; }
          return { ok: true };
        }
        // مجموعة المحلات (مثل 0030_shop_groups.sql)
        if (fn.startsWith('cashier_group_')) {
          if (server.old) throw new HttpError(404, { code: 'PGRST202', message: 'no function' }, fn);
          const accOf = (shop) => [...accounts].find(([, x]) => x.shop === shop);
          const root = (shop) => group.root.get(shop) || shop;
          const open = (shop) => isMember(shop, uid()) && group.access.has(`${uid()}|${root(shop)}`);
          const deny = () => { throw new HttpError(403, { code: '42501', message: 'group is locked' }, fn); };
          const take = (kind) => { const t = group.tokens.get(a.p_token); if (!t || !!t.target !== kind) return null; group.tokens.delete(a.p_token); return t; };
          const inGroup = (r) => [r, ...[...group.root].filter(([k, v]) => v === r && k !== r).map(([k]) => k)];
          if (fn === 'cashier_group_enter') {
            const t = take(true);
            if (!t) return { ok: false, reason: 'expired' };
            members.get(t.target).add(uid()); group.access.add(`${uid()}|${t.root}`);
            const shop = tbl('cashier_shops').get(t.target);
            return { ok: true, shop_id: t.target, name: shop.name, root: t.root, phone: accOf(t.target)?.[0] || null };
          }
          if (!isMember(a.p_shop, uid())) deny();
          const r = root(a.p_shop);
          if (fn === 'cashier_group_unlock') {
            const acc = accOf(r);
            if (!acc) return { ok: false, reason: 'no_account' };
            if (acc[1].pass !== a.p_password) return { ok: false, reason: 'bad' };
            group.access.add(`${uid()}|${r}`);
            return { ok: true, root: r };
          }
          if (fn === 'cashier_group_list') {
            if (!open(a.p_shop)) return { open: false, root: r, branch: r !== a.p_shop, account: !!accOf(r), size: r === a.p_shop && group.root.has(r) ? inGroup(r).length : 0 };
            return { open: true, root: r, branch: r !== a.p_shop, account: true, shops: inGroup(r).map((id) => { const x = tbl('cashier_shops').get(id); return { id, name: x.name, type: x.shop_type, currency: x.base_currency || 'ILS', root: id === r, phone: accOf(id)?.[0] || null, active: true }; }) };
          }
          if (fn === 'cashier_group_join') {
            const t = take(false);
            if (!t) return { ok: false, reason: 'expired' };
            if (group.root.has(a.p_shop) && group.root.get(a.p_shop) !== t.root) return { ok: false, reason: 'other_group' };
            group.root.set(t.root, t.root); group.root.set(a.p_shop, t.root); group.access.add(`${uid()}|${t.root}`);
            return { ok: true, root: t.root };
          }
          if (!open(a.p_shop)) deny();
          if (fn === 'cashier_group_token') {
            if (a.p_target && !inGroup(r).includes(a.p_target)) deny();
            const k = `tok-${++seq}`;
            group.tokens.set(k, { root: r, target: a.p_target || null });
            return k;
          }
          if (fn === 'cashier_group_leave') {
            if (a.p_target === r) return { ok: false, reason: 'root' };
            if (!accOf(a.p_target)) return { ok: false, reason: 'no_account' };
            group.root.delete(a.p_target);
            return { ok: true };
          }
          if (fn === 'cashier_group_summary') {
            const of = (t, id) => [...tbl(t).values()].filter((x) => x.shop_id === id);
            const live = (rows) => new Set(rows.filter((x) => !x.deleted).map((x) => x.id));
            const iso = (rows) => rows.map((x) => ({ ...x, created_at: new Date(x.created_at).toISOString(), ...(x.spent_at ? { spent_at: new Date(x.spent_at).toISOString() } : {}) }));
            return inGroup(r).map((id) => ({ id, name: tbl('cashier_shops').get(id).name, currency: 'ILS', root: id === r, ...shopNumbers({
              invoices: iso(of('cashier_invoices', id)), payments: iso(of('cashier_payments', id)), expenses: iso(of('cashier_expenses', id)), customerEntries: of('cashier_customer_entries', id), supplierEntries: of('cashier_supplier_entries', id),
              customers: live(of('cashier_customers', id)), suppliers: live(of('cashier_suppliers', id)), from: a.p_from, to: a.p_to }) }));
          }
        }
        // فاتورة في دفترين (مثل 0031_shared_invoices.sql)
        if (fn.startsWith('cashier_share_')) {
          if (server.old) throw new HttpError(404, { code: 'PGRST202', message: 'no function' }, fn);
          const mine = (shop) => { if (!isMember(shop, uid())) throw new HttpError(403, { code: '42501', message: 'not a member' }, fn); };
          const copy = (x) => JSON.parse(JSON.stringify(x));
          const at = (row) => { row.updated = ++seq; row.updated_at = new Date().toISOString(); };
          const find = () => shared.rows.find((x) => x.code === String(a.p_code).toUpperCase());
          if (fn === 'cashier_share_send') {
            mine(a.p_shop);
            if (!Array.isArray(a.p_doc?.lines) || !a.p_doc.lines.length || a.p_doc.lines.length > 300) throw new HttpError(400, { code: '22023', message: 'bad document' }, fn);
            let s = shared.rows.find((x) => x.from_shop === a.p_shop && x.invoice_id === a.p_invoice);
            if (!s) {
              const code = String(shared.rows.length + 2).padStart(12, 'ABCDEFGHJKMN').replace(/[01]/g, 'Z').slice(-12);
              s = { code, from_shop: a.p_shop, invoice_id: a.p_invoice, customer_id: a.p_customer, to_shop: shared.partners.get(`${a.p_shop}|${a.p_customer}`) || null, doc: copy(a.p_doc), status: 'sent', answer: null, created_at: new Date().toISOString() };
              at(s); shared.rows.push(s);
            } else if (s.status === 'cancelled') { s.status = 'sent'; s.answer = null; at(s); }
            return { ok: true, code: s.code, status: s.status, linked: !!s.to_shop };
          }
          if (fn === 'cashier_share_cancel') {
            mine(a.p_shop);
            const s = shared.rows.find((x) => x.from_shop === a.p_shop && x.invoice_id === a.p_invoice && x.status !== 'cancelled');
            if (s) { s.status = 'cancelled'; at(s); }
            return !!s;
          }
          if (fn === 'cashier_share_open') { const s = find(); if (!s) return null; const { balance, ...doc } = copy(s.doc); return { doc, status: s.status, answer: s.answer, taken: !!s.to_shop, at: s.created_at }; }
          if (fn === 'cashier_share_take') {
            mine(a.p_shop);
            const s = find();
            const no = !s ? 'none' : s.from_shop === a.p_shop ? 'own' : s.to_shop && s.to_shop !== a.p_shop ? 'taken' : s.status === 'cancelled' ? 'cancelled' : null;
            if (no) return { ok: false, reason: no };
            if (!s.to_shop) { s.to_shop = a.p_shop; at(s); const k = `${s.from_shop}|${s.customer_id}`; if (s.customer_id && !shared.partners.has(k)) shared.partners.set(k, a.p_shop); }
            return { ok: true, code: s.code, from: s.from_shop, doc: copy(s.doc), status: s.status, answer: s.answer, at: s.created_at };
          }
          if (fn === 'cashier_share_answer') {
            const s = find();
            const no = !s ? 'none' : s.status === 'cancelled' ? 'cancelled' : s.to_shop ? (a.p_shop === s.to_shop && isMember(a.p_shop, uid()) ? null : 'taken') : s.status === 'answered' ? 'answered' : null;
            if (no) return { ok: false, reason: no };
            s.status = 'answered'; s.answer = copy(a.p_answer); at(s);
            return { ok: true };
          }
          if (fn === 'cashier_share_news') {
            mine(a.p_shop);
            const news = shared.rows.filter((x) => x.updated > Number(a.p_since || 0));
            return copy({ now: String(seq),
              inbox: news.filter((x) => x.to_shop === a.p_shop).map((x) => ({ code: x.code, from: x.from_shop, doc: x.doc, status: x.status, answer: x.answer, at: x.created_at })),
              sent: news.filter((x) => x.from_shop === a.p_shop).map((x) => ({ invoice_id: x.invoice_id, code: x.code, status: x.status, answer: x.answer, linked: !!x.to_shop, to: x.to_shop ? tbl('cashier_shops').get(x.to_shop).name : null, at: x.updated_at })),
              partners: [...shared.partners.keys()].filter((k) => k.startsWith(`${a.p_shop}|`)).map((k) => ({ customer_id: k.split('|')[1], at: shared.since || new Date(0).toISOString() })) });
          }
          if (fn === 'cashier_share_stop') {
            mine(a.p_shop);
            let hit = false;
            for (const [k, to] of shared.partners) if (a.p_from ? k.startsWith(`${a.p_from}|`) && to === a.p_shop : k === `${a.p_shop}|${a.p_customer}`) { shared.partners.delete(k); hit = true; }
            return hit;
          }
        }
        if (fn === 'cashier_account_logout') {
          if (server.old) throw new HttpError(404, { code: 'PGRST202', message: 'no function' }, fn);
          return !!members.get(a.p_shop)?.delete(uid());
        }
        if (fn === 'cashier_account_login') {
          const acc = accounts.get(a.p_phone);
          if (!acc) return { ok: false, reason: 'bad' };
          if (acc.fails >= 5) return { ok: false, reason: 'locked', wait: 30 };
          if (acc.pass !== a.p_password) { acc.fails++; return { ok: false, reason: 'bad' }; }
          acc.fails = 0;
          if (server.frozen.has(acc.shop)) return { ok: false, reason: 'frozen' };
          members.get(acc.shop).add(uid());
          const shop = tbl('cashier_shops').get(acc.shop);
          return { ok: true, shop_id: acc.shop, name: shop && shop.name };
        }
        throw new HttpError(404, { message: `no rpc ${fn}` }, fn);
      },
    };
    return { auth, rest };
  };

  return server;
}
