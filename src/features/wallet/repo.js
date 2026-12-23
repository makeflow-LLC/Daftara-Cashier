// تسجيل ما استُلم بالمحفظة بعد أن يتأكد صاحب المحل من وصوله (لا اكتشاف تلقائي: لا صلاحية SMS).
// يُسجَّل تحويلًا بطريقة دفع باسم المحفظة («جوال باي»)، فيظهر في الصندوق تحت اسمها ولا يدخل الدرج.
import { WALLETS } from '../../domain/wallet.js';

export const WALLET_NOTE = 'استلام بالمحفظة (QR)';

export function createWalletRepo({ db, store, customers, transfers = null }) {
  const repo = {
    /** طريقة الدفع باسم المحفظة: الموجودة، أو تُنشأ عند أول استلام. */
    async method(walletId) {
      // محفظة من محافظ المحل (فيها methods) أو معرّف محفظة جاهزة
      const w = walletId && typeof walletId === 'object' ? walletId : WALLETS[walletId];
      if (!w || !w.methods || !w.methods.length) throw new Error('محفظة غير معروفة');
      const all = (await db.payment_methods.toArray()).filter((m) => !m.deleted && m.kind === 'transfer');
      // الاسم كما في المحافظ الجاهزة (domain/features.js: «محفظة بال باي»، «جوال باي») أو المختصر
      const same = all.find((m) => w.methods.includes(m.name.trim()));
      if (same) return same;
      return store.put('payment_methods', { name: w.methods[0], kind: 'transfer', fee_bp: 0, active: true, sort: 50 });
    },

    /**
     * يسجّل المبلغ (بأصغر وحدة للعملة). مع customerId: دفعة على حساب الزبون تنقص دينه.
     * بلا زبون: استلام حر من أي مشترٍ. wallet: محفظة من shopWallets (للمخصّصة)، أو walletId لجاهزة.
     */
    async receive({ walletId = null, wallet = null, amount, customerId = null, notice = null }) {
      if (!Number.isSafeInteger(amount) || amount <= 0) throw Object.assign(new Error('invalid'), { errors: { amount: 'اكتب المبلغ' } });
      const method = await repo.method(wallet || walletId);
      if (customerId) return customers.recordPayment(customerId, amount, method, { notice });
      return store.write(async (w) => {
        const p = await w.append('payments', { direction: 'in', method_id: method.id, method_kind: 'transfer', amount, cash_session_id: null, note: WALLET_NOTE });
        if (notice && transfers) await transfers.write(w, p.id, notice);
        return p;
      });
    },
  };
  return repo;
}
