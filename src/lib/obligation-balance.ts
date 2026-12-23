// Money math for an obligation that may be in a foreign currency.
// Everything is shown in ₪; the original currency is kept alongside.
//  - The obligation's ₪ total uses the rate saved on the day of the commitment.
//  - Each payment counts in ₪ at the rate saved on its own day (amountIls).
//  - Payments made in the obligation's own currency that together cover the
//    original amount mark it fully paid (no leftover from rate changes).

export interface BalanceObligation {
  recurringAmount: number | string;
  currency?: number | null;
  exchangeRate?: number | string | null;
  amountIls?: number | string | null;
}
export interface BalanceTx {
  amount: number | string;
  currency?: number | null;
  amountIls?: number | string | null;
  statusCode?: number | null;
}

export const PAID_CODES = new Set([0, 4, 11, 22]);

const num = (v: unknown) => Number(v ?? 0) || 0;

/** ₪ rate per 1 unit of the obligation's currency (1 for shekel). */
export function obligationRate(o: BalanceObligation): number {
  const cur = o.currency ?? 1;
  if (cur === 1) return 1;
  const r = num(o.exchangeRate);
  if (r > 0) return r;
  const amt = num(o.recurringAmount);
  const ils = num(o.amountIls);
  return amt > 0 && ils > 0 ? ils / amt : 1;
}

/** The transaction's value in ₪. */
export function txIls(t: BalanceTx, o?: BalanceObligation): number {
  const cur = t.currency ?? 1;
  if (cur === 1) return num(t.amount);
  if (t.amountIls != null && t.amountIls !== "") return num(t.amountIls);
  // No saved ₪ value: use the obligation's rate when it is the same currency.
  return o && (o.currency ?? 1) === cur ? num(t.amount) * obligationRate(o) : num(t.amount);
}

export function obligationFigures(o: BalanceObligation, txs: BalanceTx[], onlyPaid = true) {
  const cur = o.currency ?? 1;
  const rate = obligationRate(o);
  const totalOrig = num(o.recurringAmount);
  const totalIls = cur === 1 ? totalOrig : num(o.amountIls) > 0 ? num(o.amountIls) : totalOrig * rate;
  const paidTxs = onlyPaid
    ? txs.filter((t) => t.statusCode != null && PAID_CODES.has(t.statusCode))
    : txs;
  const paidIls = paidTxs.reduce((s, t) => s + txIls(t, o), 0);
  // Payments in the obligation's own currency, in that currency.
  const paidSameCur = paidTxs
    .filter((t) => (t.currency ?? 1) === cur)
    .reduce((s, t) => s + num(t.amount), 0);
  const covered = cur !== 1 && paidSameCur >= totalOrig - 0.005;
  const balanceIls = covered ? 0 : Math.max(0, totalIls - paidIls);
  // Balance in the obligation's own currency (what a new charge should ask for).
  const paidOrig = paidTxs.reduce(
    (s, t) => s + ((t.currency ?? 1) === cur ? num(t.amount) : txIls(t, o) / rate),
    0,
  );
  const balanceOrig = covered ? 0 : Math.max(0, totalOrig - paidOrig);
  return { currency: cur, rate, totalOrig, totalIls, paidIls, balanceIls, balanceOrig, covered };
}
