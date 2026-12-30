"use client";

import { TxNote } from "@/components/SplitNote";
import { confirmDialog, uiAlert } from "@/components/AppDialog";
import { EmailToInput } from "@/components/EmailToInput";
import { useEffect, useState, useCallback, useRef, use } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { api, peek } from "@/lib/client";
import { formatCurrency, formatMoney, formatDate, currencyIso } from "@/lib/format";
import { obligationFigures, obligationRate, txIls, type BalanceTx } from "@/lib/obligation-balance";
import { PAYMENT_METHOD, statusLabel, KESHER_SUCCESS_CODES } from "@/lib/constants";
import {
  Modal,
  ObligationStatusBadge,
  TxStatusBadge,
  ConfirmButton,
  EmptyState,
} from "@/components/ui";
import { ContactForm, type ContactData } from "@/components/ContactForm";
import { ObligationForm } from "@/components/ObligationForm";
import { ObligationDetailModal } from "@/components/ObligationDetailModal";
import { SpecialDonationForm } from "@/components/SpecialDonationForm";
import { DonationChargeModal } from "@/components/DonationChargeModal";
import { CreditCardsSection, type CreditCard } from "@/components/CreditCardsSection";
import { KesherAdoptForm } from "@/components/KesherAdoptForm";
import { renderSimcha, DEFAULT_SIMCHA_TEMPLATE, SIMCHA_OCCASIONS, SIMCHA_SUBJECT } from "@/lib/email/simcha";
import {
  buildStatementTable,
  renderStatement,
  DEFAULT_STATEMENT_TEMPLATE,
  type StatementRow,
} from "@/lib/email/statement";

interface Obligation {
  id: number;
  kind: "income" | "expense";
  categoryId: number | null;
  chargeType?: "recurring" | "installments" | "onetime";
  recurringAmount: number;
  currency: number;
  amountIls: number | null;
  numPayments: number;
  chargeDay: number | null;
  status: string;
  paymentMethod: string;
  startDate: string;
  comment: string | null;
  creditCardId?: number | null;
  kesherObligationReference?: string | null;
  category: { category: string; mainCategory: string } | null;
}
interface Transaction {
  id: number;
  obligationId: number | null;
  amount: number;
  currency: number;
  amountIls: number | null;
  transactionDate: string;
  transactionType: string;
  chargeOptionType: string;
  statusCode: number | null;
  statusText: string | null;
  kind: string;
  source: string;
  comment: string | null;
  bank: string | null;
  branch: string | null;
  account: string | null;
  receiptDocNumber: string | null;
}
interface SpecialDonationRow {
  id: number;
  contactId: number;
  categoryId: number;
  amount: number;
  currency: number;
  occasion: string | null;
  donationType: string | null;
  entryDate: string;
  note: string | null;
  inGilyon: boolean;
  obligationId: number | null;
  category: { category: string } | null;
}
interface Contact extends ContactData {
  id: number;
  firstName: string;
  specialDonations?: SpecialDonationRow[];
  obligations: Obligation[];
  transactions: Transaction[];
  creditCards: CreditCard[];
}

// A charge "passed" (נגבה) when its Kesher status is a settled/approved code;
// it "failed" (לא עבר) on a decline (סירוב) or a known failure status.
const TX_FAILED_CODES = new Set([5, 6, 7, 9, 14, 15, 16, 23]);
function txPassed(t: Transaction): boolean {
  return t.statusCode != null && KESHER_SUCCESS_CODES.has(t.statusCode);
}

// Full display name including the before/after titles (תואר לפני / תואר אחרי).
function fullName(c: {
  titleBefore?: string | null;
  firstName?: string;
  lastName?: string | null;
  titleAfter?: string | null;
}): string {
  return [c.titleBefore, c.firstName, c.lastName, c.titleAfter]
    .map((s) => s?.trim())
    .filter(Boolean)
    .join(" ");
}
function txFailed(t: Transaction): boolean {
  if (txPassed(t)) return false;
  const st = t.statusText ?? "";
  if (/סירוב|נדח|נכשל|בוטל/.test(st) || /declin|fail/i.test(st)) return true;
  return t.statusCode != null && TX_FAILED_CODES.has(t.statusCode);
}
// A זיכוי: marked by hand / by the Kesher webhook (comment starts with "זיכוי"), or
// every transaction on it is a credit (covers credits that arrived earlier).
function isCreditObl(o: { comment?: string | null }, txs: Transaction[]): boolean {
  if ((o.comment ?? "").startsWith("זיכוי")) return true;
  return txs.length > 0 && txs.every((t) => t.transactionType === "credit");
}
// ₪ value of the transactions (each at its own saved rate).
function sum(txs: Transaction[]): number {
  return txs.reduce((s, t) => s + txIls(t), 0);
}

// The obligation's ₪ value for cross-currency summing (foreign → stored amountIls).
function oblIlsAmt(o: Obligation): number {
  return o.currency === 1 ? Number(o.recurringAmount) : Number(o.amountIls ?? o.recurringAmount);
}
// "ללא הגבלה" — an ongoing standing order with no fixed end. Both 999 (Kesher's
// unlimited sentinel) and 9999 (the system's) mean the same thing.
const UNLIMITED_PAYMENTS = new Set([999, 9999]);
function isOngoing(o: Obligation): boolean {
  return o.chargeType !== "onetime" && UNLIMITED_PAYMENTS.has(o.numPayments);
}
// FULL committed amount in the obligation's OWN currency (displayed with its symbol):
//   one-time  = the single amount; installments = recurringAmount (already the total);
//   recurring = monthly × payments (null when ongoing — no fixed total).
function oblFullAmount(o: Obligation): number | null {
  if (isOngoing(o)) return null;
  const amt = Number(o.recurringAmount);
  if (o.chargeType === "installments") return amt;
  const n = o.chargeType === "onetime" ? 1 : o.numPayments;
  return amt * n;
}
// Single-payment amount in the obligation's own currency.
function oblPerPayment(o: Obligation): number {
  const amt = Number(o.recurringAmount);
  if (o.chargeType === "installments") return o.numPayments > 0 ? amt / o.numPayments : amt;
  return amt;
}

// Yearly summary of the ללא-הגבלה (ongoing) hoks in a set of obligations — for the
// "הוראת קבע חודשיות" strip shown inside a category group. null when none are ongoing.
function ongoingSummaryFor(obligations: Obligation[], transactions: Transaction[]) {
  const ongoing = obligations.filter(isOngoing);
  if (ongoing.length === 0) return null;
  // When all ongoing hoks share one currency, show that currency with the original
  // amounts; a mixed-currency group is summed in ₪ (via amountIls) for comparability.
  const currencies = new Set(ongoing.map((o) => o.currency));
  const currency = 1; // summaries are always in ₪
  const foreign = false;
  const oAmt = (o: Obligation) => (foreign ? Number(o.recurringAmount) : oblIlsAmt(o));
  const tAmt = (t: Transaction) => (foreign ? Number(t.amount) : Number(t.amountIls ?? t.amount));

  const year = new Date().getFullYear();
  const ids = new Set(ongoing.map((o) => o.id));
  let monthly = 0; // אמור לתת (חודשי)
  let yearExpected = 0; // אמור לתת (השנה)
  for (const o of ongoing) {
    if (o.status !== "active") continue; // only active hoks are "expected to give"
    monthly += oAmt(o);
    const start = new Date(o.startDate);
    const sy = start.getFullYear();
    const months = sy > year ? 0 : sy < year ? 12 : 12 - start.getMonth();
    yearExpected += oAmt(o) * months;
  }
  const yearTx = transactions.filter(
    (t) => t.obligationId != null && ids.has(t.obligationId) && new Date(t.transactionDate).getFullYear() === year,
  );
  const collectedYear = yearTx.filter(txPassed).reduce((s, t) => s + tAmt(t), 0);
  const failedYear = yearTx.filter(txFailed).reduce((s, t) => s + tAmt(t), 0);
  // Only cancelled/finished ongoing hoks and nothing collected this year → nothing to show.
  if (!ongoing.some((o) => o.status === "active") && collectedYear === 0 && failedYear === 0) return null;
  return {
    year,
    currency,
    monthly,
    yearExpected,
    collectedYear,
    failedYear,
    remainingYear: Math.max(0, yearExpected - collectedYear),
  };
}

// The "הוראת קבע חודשיות" summary strip rendered inside a category group.
function OngoingSummaryStrip({ s }: { s: NonNullable<ReturnType<typeof ongoingSummaryFor>> }) {
  return (
    <div className="border-t border-gray-200 bg-amber-50/40 px-3 py-3">
      <div className="mb-2 text-right text-xs font-bold text-amber-700">
        הוראת קבע חודשיות ({s.year})
      </div>
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 sm:grid-cols-3 xl:grid-cols-5">
        <SummaryCard label="אמור לתת (חודשי)" value={formatCurrency(s.monthly, s.currency)} tone="blue" />
        <SummaryCard label={`אמור לתת (${s.year})`} value={formatCurrency(s.yearExpected, s.currency)} tone="blue" />
        <SummaryCard label="נגבה השנה" value={formatCurrency(s.collectedYear, s.currency)} tone="green" />
        <SummaryCard label="לא עבר (השנה)" value={formatCurrency(s.failedYear, s.currency)} tone="red" />
        <SummaryCard label="נשאר לשנה" value={formatCurrency(s.remainingYear, s.currency)} tone="red" />
      </div>
    </div>
  );
}

export default function ContactProfile({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const router = useRouter();
  const [contact, setContact] = useState<Contact | null>(() => peek<Contact>(`/api/contacts/${id}`) ?? null);
  const [loading, setLoading] = useState(() => peek(`/api/contacts/${id}`) === undefined);
  const [editOpen, setEditOpen] = useState(false);
  const [oblOpen, setOblOpen] = useState(false);
  const [cardsOpen, setCardsOpen] = useState(false);
  const [adoptOpen, setAdoptOpen] = useState(false);
  const [emailOpen, setEmailOpen] = useState(false);
  const [simchaOpen, setSimchaOpen] = useState(false);
  const [statementOpen, setStatementOpen] = useState(false);
  const [openOblId, setOpenOblId] = useState<number | null>(null);
  // Collapsed category groups in the obligations table (by category name).
  const [rowMenu, setRowMenu] = useState<{ x: number; y: number; obl: Obligation; credit: boolean } | null>(null);
  const [sdEdit, setSdEdit] = useState<SpecialDonationRow | null>(null);
  const [sdCharge, setSdCharge] = useState<SpecialDonationRow | null>(null);
  const [sdOpts, setSdOpts] = useState<{ gilyonot: { id: number; category: string }[]; leregel: string[]; types: string[] } | null>(null);
  // Open instantly from cache, then fill the option lists in the background.
  async function openSdEdit(d: SpecialDonationRow) {
    const cat = peek<{ id: number; category: string; scopes?: string[] }[]>("/api/categories");
    const opts0 = peek<{ listKey: string; value: string }[]>("/api/list-options");
    const toOpts = (
      cats: { id: number; category: string; scopes?: string[] }[],
      opts: { listKey: string; value: string }[],
    ) => ({
      gilyonot: cats.filter((c) => c.scopes?.includes("donations")).map((c) => ({ id: c.id, category: c.category })),
      leregel: opts.filter((o) => o.listKey === "leregel").map((o) => o.value),
      types: opts.filter((o) => o.listKey === "donationType").map((o) => o.value),
    });
    setSdOpts(toOpts(cat ?? [], opts0 ?? []));
    setSdEdit(d);
    try {
      const [cats, opts] = await Promise.all([
        api<{ id: number; category: string; scopes?: string[] }[]>("/api/categories"),
        api<{ listKey: string; value: string }[]>("/api/list-options"),
      ]);
      setSdOpts(toOpts(cats, opts));
    } catch {
      /* keep what we have */
    }
  }
  const [collapsedCats, setCollapsedCats] = useState<Set<string>>(new Set());
  const toggleCat = (cat: string) =>
    setCollapsedCats((prev) => {
      const next = new Set(prev);
      if (next.has(cat)) next.delete(cat);
      else next.add(cat);
      return next;
    });

  // Currency exchange rates (ISO code -> ₪ per 1 unit), used to show the shekel
  // value of foreign amounts that don't have a stored amountIls.
  const [rates, setRates] = useState<Record<string, number>>({});

  const load = useCallback(async () => {
    const data = await api<Contact>(`/api/contacts/${id}`);
    setContact(data);
    setLoading(false);
  }, [id]);

  useEffect(() => {
    load();
  }, [load]);

  // Collapse all obligation category-groups by default (once, on first load), so
  // the first view is clean — the user expands what they want.
  const didInitCollapse = useRef(false);
  useEffect(() => {
    if (didInitCollapse.current || !contact) return;
    didInitCollapse.current = true;
    // Returning to this contact: restore which groups were open/closed.
    try {
      const saved = sessionStorage.getItem(`contact:${id}:collapsed`);
      if (saved) {
        setCollapsedCats(new Set(JSON.parse(saved) as string[]));
        return;
      }
    } catch {
      /* ignore */
    }
    const cats = new Set<string>();
    for (const o of contact.obligations) cats.add(o.category?.category ?? "ללא קטגוריה");
    setCollapsedCats(cats);
  }, [contact, id]);
  useEffect(() => {
    if (!didInitCollapse.current) return;
    try {
      sessionStorage.setItem(`contact:${id}:collapsed`, JSON.stringify([...collapsedCats]));
    } catch {
      /* ignore */
    }
  }, [collapsedCats, id]);

  useEffect(() => {
    api<{ code: string; rateToIls: number }[]>("/api/currency-rates")
      .then((rows) => {
        const m: Record<string, number> = {};
        for (const r of rows) m[r.code] = Number(r.rateToIls);
        setRates(m);
      })
      .catch(() => {});
  }, []);

  // Like formatMoney, but if a foreign amount has no stored ₪ value, convert it
  // on the fly with the current exchange rate so the shekel value still shows.
  const showMoney = (
    amount: number | string | null | undefined,
    currency = 1,
    amountIls?: number | string | null,
  ): string => {
    let ils = amountIls;
    if (currency !== 1 && (ils == null || ils === "")) {
      const rate = rates[currencyIso(currency)];
      if (rate) ils = Number(amount ?? 0) * rate;
    }
    return formatMoney(amount, currency, ils);
  };

  async function deleteContact() {
    await api(`/api/contacts/${id}`, { method: "DELETE" });
    router.push("/contacts");
  }

  if (loading) return <div className="card p-8 text-center text-gray-400">טוען…</div>;
  if (!contact) return <EmptyState message="איש קשר לא נמצא" />;

  // Group obligations by category for the table (— => "ללא קטגוריה"), preserving
  // first-seen order. Each group carries the count + total amount for its header.
  const NO_CATEGORY = "ללא קטגוריה";
  const oblGroups = (() => {
    const map = new Map<string, Contact["obligations"]>();
    for (const o of contact.obligations) {
      const cat = o.category?.category ?? NO_CATEGORY;
      if (!map.has(cat)) map.set(cat, []);
      map.get(cat)!.push(o);
    }
    return Array.from(map.entries()).map(([category, obligations]) => {
      const ids = new Set(obligations.map((o) => o.id));
      const txs = contact.transactions.filter((t) => t.obligationId != null && ids.has(t.obligationId));
      const passed = txs.filter(txPassed);
      const failed = txs.filter(txFailed);
      return {
        category,
        obligations,
        total: obligations.reduce((s, o) => s + Number(o.recurringAmount), 0),
        collected: sum(passed),
        passedCount: passed.length,
        failedTotal: sum(failed),
        failedCount: failed.length,
      };
    });
  })();

  // Financial summary across the person's (non-cancelled) obligations. Amounts
  // use the ₪ value (amountIls) when the record is in a foreign currency.
  //   חוב = full plan total − amount actually paid (all still-owed, due or not).
  const money = (() => {
    const now = new Date();
    // When all the person's (non-cancelled) obligations share one currency, show the
    // cards in that currency with the original amounts; otherwise sum in ₪ (amountIls).
    const active = contact.obligations.filter((o) => o.status !== "cancelled");
    const currencies = new Set(active.map((o) => o.currency));
    const displayCurrency = 1; // summaries are always in ₪
    const foreign = false;
    const oAmt = (o: Obligation) => (foreign ? Number(o.recurringAmount) : oblIlsAmt(o));
    const tAmt = (t: Transaction) => (foreign ? Number(t.amount) : Number(t.amountIls ?? t.amount));

    let committed = 0;
    let debt = 0; // committed - paid, per fixed-term obligation (all still owed)
    let future = 0; // amount of payments not yet due
    for (const o of contact.obligations) {
      if (o.status === "cancelled") continue;
      const amt = oAmt(o);
      const n = o.numPayments;
      const ongoing = isOngoing(o);
      const numPay = o.chargeType === "onetime" ? 1 : n;
      const perPayment = o.chargeType === "installments" ? (n > 0 ? amt / n : amt) : amt;
      const total = ongoing ? null : o.chargeType === "installments" ? amt : perPayment * numPay;
      // ללא הגבלה (ongoing) hoks have no fixed total → excluded from סך הכנסות / חוב /
      // תשלומים עתידיים. Their actual collected/failed still count (summed below from
      // all transactions), and they get their own yearly summary card.
      if (total == null) continue;
      const paid = contact.transactions
        .filter((t) => t.obligationId === o.id && txPassed(t))
        .reduce((s, t) => s + tAmt(t), 0);
      committed += total;
      debt += Math.max(0, total - paid);
      // payments not yet due (by month) = future payments still to come
      const start = new Date(o.startDate);
      let periods = 0;
      if (start <= now) {
        periods =
          o.chargeType === "onetime"
            ? 1
            : (now.getFullYear() - start.getFullYear()) * 12 + (now.getMonth() - start.getMonth()) + 1;
      }
      future += Math.max(0, numPay - Math.min(periods, numPay)) * perPayment;
    }
    const collected = contact.transactions.filter(txPassed).reduce((s, t) => s + tAmt(t), 0);
    const failed = contact.transactions.filter(txFailed).reduce((s, t) => s + tAmt(t), 0);
    return { committed, collected, failed, debt, future, currency: displayCurrency };
  })();

  // Per-category payment breakdown (for the "דוח תשלומים" email).
  const statementRows = (() => {
    const byCat = new Map<string, { category: string; committed: number; paid: number }>();
    for (const o of contact.obligations) {
      if (o.status === "cancelled") continue;
      const cat = o.category?.category ?? "ללא קטגוריה";
      const amt = o.currency === 1 ? Number(o.recurringAmount) : Number(o.amountIls ?? o.recurringAmount);
      const n = o.numPayments;
      const ongoing = isOngoing(o);
      const numPay = o.chargeType === "onetime" ? 1 : n;
      const perPayment = o.chargeType === "installments" ? (n > 0 ? amt / n : amt) : amt;
      const total = ongoing ? null : o.chargeType === "installments" ? amt : perPayment * numPay;
      const paid = contact.transactions
        .filter((t) => t.obligationId === o.id && txPassed(t))
        .reduce((s, t) => s + Number(t.amountIls ?? t.amount), 0);
      const e = byCat.get(cat) ?? { category: cat, committed: 0, paid: 0 };
      e.paid += paid;
      e.committed += total ?? paid; // ongoing hoks: no fixed total → use paid
      byCat.set(cat, e);
    }
    return [...byCat.values()]
      .map((e) => ({ ...e, remaining: Math.max(0, e.committed - e.paid) }))
      .filter((e) => e.paid > 0 || e.committed > 0)
      .sort((a, b) => b.paid - a.paid);
  })();

  // Sub-categories under the "הו"ק" main category this contact holds (shown as
  // badges next to the name). Quote-insensitive match (״ vs ").
  const isHok = (m?: string | null) => !!m && m.replace(/["'״׳]/g, "").trim() === "הוק";
  const hokSubs = [
    ...new Set(
      contact.obligations
        .filter((o) => isHok(o.category?.mainCategory))
        .map((o) => o.category!.category),
    ),
  ];

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <Link href="/contacts" className="text-sm text-brand-600 hover:underline">
            ← חזרה לאנשי קשר
          </Link>
          <h1 className="mt-1 text-2xl font-bold text-gray-900">{fullName(contact)}</h1>
          {hokSubs.length > 0 && (
            <div className="mt-2 flex flex-wrap gap-2">
              {hokSubs.map((s) => (
                <span
                  key={s}
                  className="inline-flex items-center gap-1.5 rounded-full bg-gradient-to-l from-emerald-500 via-green-500 to-teal-500 px-3 py-1 text-xs font-bold text-white shadow-[0_2px_10px_-2px_rgba(16,185,129,0.6)] ring-1 ring-white/30"
                >
                  <span className="flex h-4 w-4 items-center justify-center rounded-full bg-white/25 text-[10px]">⭐</span>
                  <span className="opacity-90">הו״ק</span>
                  <span className="font-extrabold">{s}</span>
                </span>
              ))}
            </div>
          )}
        </div>
        <div className="flex flex-wrap gap-2">
          <button className="btn-secondary" onClick={() => setStatementOpen(true)}>
            📄 דוח תשלומים
          </button>
          <button className="btn-secondary" onClick={() => setSimchaOpen(true)}>
            🎉 שמחות
          </button>
          <button className="btn-secondary" onClick={() => setEmailOpen(true)}>
            ✉️ שלח מייל
          </button>
          <button className="btn-secondary" onClick={() => setCardsOpen(true)}>
            💳 כרטיסי אשראי{contact.creditCards.length > 0 ? ` (${contact.creditCards.length})` : ""}
          </button>
          <ConfirmButton
            className="btn-danger"
            message="למחוק את איש הקשר? פעולה זו אינה הפיכה."
            onConfirm={deleteContact}
          >
            מחיקה
          </ConfirmButton>
        </div>
      </div>

      {/* Summary */}
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 md:grid-cols-3 xl:grid-cols-5">
        <SummaryCard label="סך הכנסות (התחייבות מלאה)" value={formatCurrency(money.committed, money.currency)} tone="blue" />
        <SummaryCard label="נגבה בפועל" value={formatCurrency(money.collected, money.currency)} tone="green" />
        <SummaryCard label="לא עבר" value={formatCurrency(money.failed, money.currency)} tone="red" />
        <SummaryCard label="חוב (יתרה לתשלום)" value={formatCurrency(money.debt, money.currency)} tone="red" />
        <SummaryCard label="תשלומים עתידיים" value={formatCurrency(money.future, money.currency)} tone="blue" />
      </div>

      <div className="grid grid-cols-1 items-start gap-6 lg:grid-cols-5">
        {/* Details — sticky, right column (RTL) — 2/5 width */}
        <div className="lg:order-1 lg:col-span-2 lg:sticky lg:top-4">
          <div className="card p-6">
            <div className="mb-5 flex items-center gap-4">
              <div className="flex h-14 w-14 shrink-0 items-center justify-center rounded-full bg-gradient-to-br from-brand-100 to-brand-200 text-2xl font-extrabold text-brand-700">
                {(contact.firstName ?? "?").trim().charAt(0) || "?"}
              </div>
              <div className="min-w-0 flex-1">
                <div className="truncate text-lg font-extrabold text-slate-800">{fullName(contact)}</div>
                {contact.city && <div className="text-sm text-slate-500">{contact.city}</div>}
              </div>
              <div className="flex shrink-0 items-center gap-2">
                <button
                  className="rounded-full border border-brand-200 px-3 py-1.5 text-xs font-semibold text-brand-700 transition-colors hover:bg-brand-50"
                  onClick={() => setEditOpen(true)}
                >
                  עריכה
                </button>
                <span className="rounded-full border border-brand-100 bg-brand-50 px-3 py-1.5 text-sm font-bold text-brand-700">
                  מס' {contact.id}
                </span>
              </div>
            </div>
            <div className="grid grid-cols-1 gap-x-6 gap-y-4 sm:grid-cols-2">
              <DetailTile icon="phone" label="טלפון" value={contact.phone} />
              <DetailTile icon="mobile" label="טלפון נוסף" value={contact.phone2} />
              <DetailTile icon="id" label="ת.ז." value={contact.tz} />
              <DetailTile icon="email" label="אימייל" value={contact.email} />
              <DetailTile icon="country" label="מדינה" value={contact.country} />
              <DetailTile icon="city" label="עיר" value={contact.city} />
              <DetailTile icon="address" label="כתובת" value={contact.address} />
              <DetailTile icon="father" label="אביו" value={contact.fatherName} />
              <DetailTile icon="fatherInLaw" label="חותנו" value={contact.fatherInLawName} />
              {((contact.country && contact.country !== "ישראל") || contact.addressZip) && (
                <DetailTile icon="zip" label="כתובת ומיקוד" value={contact.addressZip} />
              )}
            </div>
          </div>
        </div>

        {/* Obligations + their transactions — wide, left column (RTL) — 3/5 width */}
        <div className="lg:order-2 lg:col-span-3">
          <div className="card p-6">
        <div className="mb-4 flex items-center justify-between">
          <div>
            <h2 className="text-lg font-bold">התחייבויות ועסקאות</h2>
            <p className="text-sm text-gray-400">לחיצה על התחייבות פותחת עריכה וניהול העסקאות שלה</p>
          </div>
          <div className="flex gap-2">
            {oblGroups.length > 0 && (
              <button
                className="btn-secondary"
                onClick={() =>
                  setCollapsedCats((prev) =>
                    prev.size > 0 ? new Set() : new Set(oblGroups.map((g) => g.category)),
                  )
                }
              >
                {collapsedCats.size > 0 ? "פרוס הכל" : "כווץ הכל"}
              </button>
            )}
            <button className="btn-secondary" onClick={() => setAdoptOpen(true)}>
              🔗 ייבוא מקשר
            </button>
            <button className="btn-primary" onClick={() => setOblOpen(true)}>
              + התחייבות
            </button>
          </div>
        </div>
        {contact.obligations.length === 0 ? (
          <p className="text-sm text-gray-400">אין התחייבויות</p>
        ) : (
          <div className="space-y-4">
            {oblGroups.map((group) => {
              const collapsed = collapsedCats.has(group.category);
              return (
                // Each category is its own card (border + shadow), fully wrapping
                // its header and rows, with a gap between cards.
                <div key={group.category} className="card overflow-hidden">
                  {/* Card header — category name, count, total, expand arrow */}
                  <button
                    type="button"
                    onClick={() => toggleCat(group.category)}
                    className="flex w-full items-center justify-between bg-gradient-to-b from-brand-500 to-brand-600 px-4 py-3 text-right transition-colors hover:from-brand-500 hover:to-brand-700"
                  >
                    <span className="flex items-center gap-2 font-bold text-white">
                      <span className="text-white/60">{collapsed ? "▸" : "▾"}</span>
                      {group.category}
                      <span className="text-xs font-normal text-white/60">
                        ({group.obligations.length})
                      </span>
                    </span>
                    <span className="flex flex-wrap items-center justify-end gap-x-4 gap-y-0.5 text-sm font-normal">
                      <span className="text-emerald-200">
                        עברו: ({group.passedCount}) {formatCurrency(group.collected)}
                      </span>
                      {group.failedCount > 0 && (
                        <span className="text-rose-200">
                          לא עבר: ({group.failedCount}) {formatCurrency(group.failedTotal)}
                        </span>
                      )}
                    </span>
                  </button>

                  {/* Card body — ongoing-hok summary strip + the obligation rows */}
                  {!collapsed && (
                    <>
                      {(() => {
                        const s = ongoingSummaryFor(group.obligations, contact.transactions);
                        return s ? <OngoingSummaryStrip s={s} /> : null;
                      })()}
                      <div className="overflow-x-auto border-t border-gray-200">
                      <table className="w-full">
                        <thead className="border-b border-gray-200">
                          <tr>
                            <th className="th">אסמכתא</th>
                            <th className="th">סכום</th>
                            <th className="th">תשלומים</th>
                            <th className="th">אמצעי</th>
                            <th className="th">עברו</th>
                            <th className="th">לא עבר</th>
                            <th className="th">נשאר</th>
                            <th className="th">סטטוס</th>
                            <th className="th"></th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-gray-100">
                          {group.obligations.map((o) => {
                            const txs = contact.transactions.filter((t) => t.obligationId === o.id);
                            const passedTxs = txs.filter(txPassed);
                            const failedTxs = txs.filter(txFailed);
                            // נשאר = full commitment − מה שעבר. ריק כשאין סכום כולל
                            // קבוע (הוראת קבע ללא הגבלה).
                            const fullAmount = oblFullAmount(o);
                            const oblRate = obligationRate(o);
                            const fig =
                              fullAmount === null
                                ? null
                                : obligationFigures(
                                    { recurringAmount: fullAmount, currency: o.currency, exchangeRate: oblRate },
                                    passedTxs as unknown as BalanceTx[],
                                  );
                            const remaining = fig ? fig.balanceIls : null; // ₪
                            const multiPayment = o.chargeType !== "onetime" && o.numPayments > 1;
                            return (
                              <tr
                                key={o.id}
                                className={`cursor-pointer hover:bg-gray-50 ${isCreditObl(o as { comment?: string | null }, txs) ? "bg-emerald-50/70" : ""}`}
                                onContextMenu={(e) => {
                                  e.preventDefault();
                                  setRowMenu({ x: e.clientX, y: e.clientY, obl: o, credit: isCreditObl(o as { comment?: string | null }, txs) });
                                }}
                                onClick={() => setOpenOblId(o.id)}
                              >
                                <td className="td num text-gray-500">
                                  {(() => {
                                    // A part of a payment split between categories: ✂ + the reference of the whole payment.
                                    const sp = txs.find((t) => (t.comment ?? "").startsWith("חלק מעסקת קשר"));
                                    const splitRef = sp
                                      ? (sp as { kesherObligationReference?: string | null }).kesherObligationReference ||
                                        (sp.comment ?? "").slice("חלק מעסקת קשר".length).trim().split(" ")[0]
                                      : null;
                                    const ref = o.kesherObligationReference ?? (splitRef && !splitRef.startsWith("#") ? splitRef : null);
                                    return (
                                      <>
                                        {sp && (
                                          <span className="ml-1 text-gray-700" title="חלק מעסקה שחולקה בין קטגוריות">
                                            ✂
                                          </span>
                                        )}
                                        {ref ?? <span className="text-gray-400">ידני</span>}
                                      </>
                                    );
                                  })()}

                                </td>
                                <td className="td">
                                  {fullAmount === null ? (
                                    // ongoing הוראת קבע — no fixed total; show the monthly amount
                                    <span>
                                      {showMoney(oblPerPayment(o), o.currency)}
                                      <span className="mr-1 text-xs text-gray-400">/ חודש</span>
                                    </span>
                                  ) : (
                                    <span>
                                      {o.currency === 1 ? (
                                        formatCurrency(fullAmount)
                                      ) : (
                                        <>
                                          {formatCurrency(fig!.totalIls)}
                                          <span className="mr-1 text-xs text-gray-400">
                                            ({formatCurrency(fullAmount, o.currency)})
                                          </span>
                                        </>
                                      )}
                                      {multiPayment && (
                                        <span className="block text-xs text-gray-400">
                                          {showMoney(oblPerPayment(o), o.currency)} × {o.numPayments}
                                        </span>
                                      )}
                                    </span>
                                  )}
                                </td>
                                <td className="td">{isOngoing(o) ? "ללא הגבלה" : o.numPayments}</td>
                                <td className="td">{statusLabel(PAYMENT_METHOD, o.paymentMethod)}</td>
                                <td className="td">
                                  {passedTxs.length > 0 ? (
                                    <span className="text-green-600">
                                      ({passedTxs.length}) {formatCurrency(sum(passedTxs))}
                                    </span>
                                  ) : (
                                    <span className="text-gray-300">—</span>
                                  )}
                                </td>
                                <td className="td">
                                  {failedTxs.length > 0 ? (
                                    <span className="text-red-600">
                                      ({failedTxs.length}) {formatCurrency(sum(failedTxs))}
                                    </span>
                                  ) : (
                                    <span className="text-gray-300">—</span>
                                  )}
                                </td>
                                <td className="td">
                                  {remaining === null ? (
                                    <span className="text-gray-300">—</span>
                                  ) : (
                                    <span className="text-amber-600">
                                      {formatCurrency(remaining)}
                                      {o.currency !== 1 && fig && (
                                        <span className="mr-1 text-xs text-gray-400">
                                          ({formatCurrency(fig.balanceOrig, o.currency)})
                                        </span>
                                      )}
                                    </span>
                                  )}
                                </td>
                                <td className="td">
                                  {o.status === "cancelled" || o.status === "paused" ? (
                                    <ObligationStatusBadge status={o.status} />
                                  ) : remaining !== null && remaining <= 0 ? (
                                    // finite obligation fully paid → finished (works for
                                    // manual entries too, which never got a Kesher event)
                                    <ObligationStatusBadge status="finished" />
                                  ) : o.paymentMethod === "cash" && remaining !== null && remaining > 0 ? (
                                    <span className="badge bg-red-100 text-red-700">חוב</span>
                                  ) : (
                                    <ObligationStatusBadge status={o.status} />
                                  )}
                                  {isCreditObl(o as { comment?: string | null }, txs) && (
                                    <span className="mr-2 rounded-full bg-emerald-100 px-2 py-0.5 text-xs font-bold text-emerald-700">
                                      זיכוי
                                    </span>
                                  )}
                                  {(o.comment ?? "").startsWith("הוקלד בטלפון") && (
                                    <span className="mr-2 rounded-full bg-sky-100 px-2 py-0.5 text-xs font-bold text-sky-700" title={o.comment ?? ""}>
                                      📞 טלפוני
                                    </span>
                                  )}
                                </td>
                                <td className="td text-left text-brand-600">‹</td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                      </div>
                    </>
                  )}
                </div>
              );
            })}
          </div>
        )}

        {/* תרומות מיוחדות — every donation recorded for this contact, one blue card
            per category (a התחייבות exists only if "התחייב לשלם" was ticked). */}
        {(contact.specialDonations ?? []).some((d) => !d.obligationId) && (
          <div className="mt-6 space-y-4">
            {(() => {
              const byCat = new Map<string, SpecialDonationRow[]>();
              // A donation with an obligation is shown in obligations only.
              for (const d of contact.specialDonations!.filter((x) => !x.obligationId)) {
                const k = d.category?.category ?? "ללא קטגוריה";
                if (!byCat.has(k)) byCat.set(k, []);
                byCat.get(k)!.push(d);
              }
              return [...byCat.entries()].map(([cat, rows]) => {
                const key = `sd:${cat}`;
                const collapsed = collapsedCats.has(key);
                return (
                  <div key={key} className="card overflow-hidden">
                    <button
                      type="button"
                      onClick={() => toggleCat(key)}
                      className="flex w-full items-center justify-between bg-gradient-to-b from-brand-500 to-brand-600 px-4 py-3 text-right transition-colors hover:from-brand-500 hover:to-brand-700"
                    >
                      <span className="flex items-center gap-2 font-bold text-white">
                        <span className="text-white/60">{collapsed ? "▸" : "▾"}</span>
                        תרומות לפי קטגוריה - {cat}
                        <span className="text-xs font-normal text-white/60">({rows.length})</span>
                      </span>
                    </button>
                    {!collapsed && (
                      <div className="overflow-x-auto">
                        <table className="w-full">
                          <thead className="border-b border-gray-200 bg-gray-50">
                            <tr>
                              <th className="th">קטגוריה</th>
                              <th className="th">לרגל</th>
                              <th className="th">סוג</th>
                              <th className="th">סכום</th>
                              <th className="th">תאריך</th>
                              <th className="th">נכנס לגיליון</th>
                              <th className="th">התחייב לשלם</th>
                              <th className="th"></th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-gray-100">
                            {rows.map((d) => (
                              <tr key={d.id}>
                                <td className="td">{d.category?.category ?? "—"}</td>
                                <td className="td">{d.occasion ?? "—"}</td>
                                <td className="td">{d.donationType ?? "—"}</td>
                                <td className="td">{formatCurrency(d.amount, d.currency)}</td>
                                <td className="td">{formatDate(d.entryDate)}</td>
                                <td className="td">{d.inGilyon ? "✓" : "—"}</td>
                                <td className="td">{d.obligationId ? "✓" : "—"}</td>
                                <td className="td">
                                  <div className="flex gap-3">
                                  <button
                                    className="text-sm font-semibold text-emerald-700 hover:underline"
                                    onClick={async () => {
                                      if (!d.obligationId && !(await confirmDialog("כדי לחייב תיווצר התחייבות לתשלום לתרומה הזו. להמשיך?"))) return;
                                      setSdCharge(d);
                                    }}
                                  >
                                    חייב
                                  </button>
                                  <button className="text-sm text-brand-600 hover:underline" onClick={() => openSdEdit(d)}>
                                    עריכה
                                  </button>
                                  <ConfirmButton
                                    className="text-sm text-red-600 hover:underline"
                                    message="למחוק תרומה זו? היא תימחק גם מלשונית תרומות לפי קטגוריה."
                                    onConfirm={async () => {
                                      try {
                                        await api(`/api/special-donations/${d.id}`, { method: "DELETE" });
                                      } catch (e) {
                                        uiAlert(e instanceof Error ? e.message : "שגיאה");
                                      }
                                      load();
                                    }}
                                  >
                                    מחיקה
                                  </ConfirmButton>
                                  </div>
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    )}
                  </div>
                );
              });
            })()}
          </div>
        )}

        {/* Transactions not linked to any obligation */}
        {contact.transactions.some((t) => !t.obligationId) && (
          <div className="mt-6">
            <h3 className="mb-2 text-sm font-semibold text-gray-500">עסקאות ללא התחייבות</h3>
            <div className="overflow-x-auto rounded-lg border border-gray-200">
              <table className="w-full">
                <thead className="border-b border-gray-200 bg-gray-50">
                  <tr>
                    <th className="th">תאריך</th>
                    <th className="th">סכום</th>
                    <th className="th">מקור</th>
                    <th className="th">סטטוס</th>
                    <th className="th">הערה</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-100">
                  {contact.transactions
                    .filter((t) => !t.obligationId)
                    .map((t) => (
                      <tr key={t.id}>
                        <td className="td">{formatDate(t.transactionDate)}</td>
                        <td className="td">{showMoney(t.amount, t.currency, t.amountIls)}</td>
                        <td className="td">{t.source === "api" ? "קשר" : "ידני"}</td>
                        <td className="td">
                          <TxStatusBadge code={t.statusCode} text={t.statusText} />
                        </td>
                        <td className="td text-gray-500"><TxNote t={t as never} /></td>
                      </tr>
                    ))}
                </tbody>
              </table>
            </div>
          </div>
        )}
          </div>
        </div>
      </div>

      <Modal open={editOpen} onClose={() => setEditOpen(false)} title="עריכת איש קשר" wide>
        <ContactForm
          contact={contact}
          onSaved={() => {
            setEditOpen(false);
            load();
          }}
          onCancel={() => setEditOpen(false)}
        />
      </Modal>
      <Modal open={oblOpen} onClose={() => setOblOpen(false)} title="התחייבות חדשה" wide>
        <ObligationForm
          fixedContactId={contact.id}
          fixedKind="income"
          categoryScope="contact"
          contactCards={contact.creditCards}
          onSaved={() => {
            setOblOpen(false);
            load();
          }}
          onCancel={() => setOblOpen(false)}
        />
      </Modal>
      {(() => {
        const obl = contact.obligations.find((o) => o.id === openOblId);
        if (!obl) return null;
        const txs = contact.transactions.filter((t) => t.obligationId === obl.id);
        return (
          <Modal
            open={true}
            onClose={() => setOpenOblId(null)}
            title={`התחייבות · ${obl.category?.category ?? (obl.kind === "income" ? "הכנסה" : "הוצאה")}`}
            wide
            xwide
          >
            <ObligationDetailModal
              obligation={obl}
              transactions={txs}
              contactId={contact.id}
              contactCards={contact.creditCards}
              onChanged={load}
              onClose={() => {
                setOpenOblId(null);
                load();
              }}
            />
          </Modal>
        );
      })()}

      {rowMenu && (
        <>
          <div
            className="fixed inset-0 z-40"
            onClick={() => setRowMenu(null)}
            onContextMenu={(e) => {
              e.preventDefault();
              setRowMenu(null);
            }}
          />
          <div
            className="fixed z-50 min-w-[170px] rounded-xl border border-gray-200 bg-white py-1 shadow-xl"
            style={{ top: rowMenu.y, left: Math.max(8, Math.min(rowMenu.x, window.innerWidth - 190)) }}
          >
            <button
              className="block w-full px-4 py-2 text-right text-sm text-emerald-700 hover:bg-emerald-50"
              onClick={async () => {
                const m = rowMenu;
                setRowMenu(null);
                try {
                  await api(`/api/obligations/${m.obl.id}/credit`, { method: "POST", body: { credit: !m.credit } });
                } catch (e) {
                  uiAlert(e instanceof Error ? e.message : "שגיאה");
                }
                load();
              }}
            >
              {rowMenu.credit ? "בטל סימון זיכוי" : "הפוך לזיכוי"}
            </button>
          </div>
        </>
      )}
      {sdEdit && sdOpts && (
        <Modal open={true} onClose={() => setSdEdit(null)} title="עריכת תרומה מיוחדת">
          <SpecialDonationForm
            contacts={[{ id: contact.id, firstName: contact.firstName, lastName: contact.lastName ?? null }]}
            gilyonot={sdOpts.gilyonot}
            defaultGilyonId={null}
            leregelOptions={sdOpts.leregel}
            donationTypeOptions={sdOpts.types}
            record={sdEdit}
            onSaved={() => {
              setSdEdit(null);
              load();
            }}
            onCancel={() => setSdEdit(null)}
          />
        </Modal>
      )}
      {sdCharge && (
        <DonationChargeModal
          donation={{ id: sdCharge.id, contactId: contact.id, obligationId: sdCharge.obligationId }}
          onClose={() => {
            setSdCharge(null);
            load();
          }}
          onChanged={load}
        />
      )}

      <Modal open={cardsOpen} onClose={() => setCardsOpen(false)} title="כרטיסי אשראי" wide>
        <CreditCardsSection contactId={contact.id} cards={contact.creditCards} onChanged={load} />
      </Modal>

      <Modal open={adoptOpen} onClose={() => setAdoptOpen(false)} title="ייבוא הוראת קבע מקשר">
        <KesherAdoptForm
          contactId={contact.id}
          onDone={() => {
            setAdoptOpen(false);
            load();
          }}
          onCancel={() => setAdoptOpen(false)}
        />
      </Modal>

      <Modal open={emailOpen} onClose={() => setEmailOpen(false)} title={`שליחת מייל ל${contact.firstName}`}>
        <ContactEmailForm
          contactId={contact.id}
          email={contact.email ?? ""}
          contactName={fullName(contact)}
          debt={money.debt}
          totalPaid={money.collected}
          phone={contact.phone ?? ""}
          rows={statementRows}
          onDone={() => setEmailOpen(false)}
          onCancel={() => setEmailOpen(false)}
        />
      </Modal>

      <Modal open={statementOpen} onClose={() => setStatementOpen(false)} title="📄 דוח תשלומים" wide xwide>
        <StatementForm
          contactId={contact.id}
          email={contact.email ?? ""}
          contactName={fullName(contact)}
          rows={statementRows}
          phone={contact.phone ?? ""}
          debt={money.debt}
          onDone={() => setStatementOpen(false)}
          onCancel={() => setStatementOpen(false)}
        />
      </Modal>

      <Modal open={simchaOpen} onClose={() => setSimchaOpen(false)} title="🎉 שליחת ברכת מזל טוב" wide>
        <SimchaForm
          contactId={contact.id}
          email={contact.email ?? ""}
          defaultName={fullName(contact)}
          hok={hokSubs.join(" · ")}
          totalPaid={money.collected}
          phone={contact.phone ?? ""}
          debt={money.debt}
          onDone={() => setSimchaOpen(false)}
          onCancel={() => setSimchaOpen(false)}
        />
      </Modal>
    </div>
  );
}

function SummaryCard({ label, value, tone }: { label: string; value: string; tone: string }) {
  const tones: Record<string, { bar: string; chip: string; text: string }> = {
    green: { bar: "from-emerald-400 to-emerald-600", chip: "bg-emerald-50 text-emerald-600", text: "text-emerald-600" },
    red: { bar: "from-rose-400 to-rose-600", chip: "bg-rose-50 text-rose-600", text: "text-rose-600" },
    blue: { bar: "from-brand-400 to-brand-600", chip: "bg-brand-50 text-brand-600", text: "text-brand-600" },
    amber: { bar: "from-amber-400 to-amber-600", chip: "bg-amber-50 text-amber-600", text: "text-amber-600" },
  };
  const t = tones[tone] ?? tones.blue;
  return (
    <div className="card relative overflow-hidden p-5">
      <div className={`absolute inset-x-0 top-0 h-1 bg-gradient-to-l ${t.bar}`} />
      <div className="text-xs font-semibold uppercase tracking-wider text-slate-400">{label}</div>
      <div className={`num mt-2 text-2xl font-extrabold ${t.text}`}>{value}</div>
    </div>
  );
}

// Clean outline icons for the contact-detail fields (sidebar icon style).
function FieldIcon({ name }: { name: string }) {
  const c = {
    width: 16, height: 16, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor",
    strokeWidth: 1.8, strokeLinecap: "round" as const, strokeLinejoin: "round" as const,
  };
  switch (name) {
    case "phone":
      return <svg {...c}><path d="M22 16.9v3a2 2 0 0 1-2.2 2 19.8 19.8 0 0 1-8.6-3.1 19.5 19.5 0 0 1-6-6A19.8 19.8 0 0 1 2 4.2 2 2 0 0 1 4 2h3a2 2 0 0 1 2 1.7c.1 1 .4 1.9.7 2.8a2 2 0 0 1-.5 2.1L8 9.9a16 16 0 0 0 6 6l1.3-1.3a2 2 0 0 1 2.1-.4c.9.3 1.8.6 2.8.7A2 2 0 0 1 22 16.9Z"/></svg>;
    case "email":
      return <svg {...c}><rect x="2" y="4" width="20" height="16" rx="2"/><path d="m22 7-10 5L2 7"/></svg>;
    case "id":
      return <svg {...c}><rect x="3" y="4" width="18" height="16" rx="2"/><circle cx="9" cy="10" r="2"/><path d="M15 8h3M15 12h3M7 16h10"/></svg>;
    case "location":
      return <svg {...c}><path d="M20 10c0 6-8 12-8 12s-8-6-8-12a8 8 0 0 1 16 0Z"/><circle cx="12" cy="10" r="3"/></svg>;
    case "home":
      return <svg {...c}><path d="m3 10 9-7 9 7"/><path d="M5 9v11a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1V9"/></svg>;
    case "person":
      return <svg {...c}><circle cx="12" cy="8" r="4"/><path d="M4 21v-1a6 6 0 0 1 12 0v1"/></svg>;
    case "title":
      return <svg {...c}><path d="m12 3 2.3 4.6 5.1.7-3.7 3.6.9 5.1-4.6-2.4-4.6 2.4.9-5.1L4.6 8.3l5.1-.7Z"/></svg>;
    case "mobile":
      return <svg {...c}><rect x="7" y="2" width="10" height="20" rx="2"/><path d="M11 18h2"/></svg>;
    case "father":
      return <svg {...c}><circle cx="12" cy="8" r="4"/><path d="M4 21v-1a6 6 0 0 1 12 0v1"/></svg>;
    case "fatherInLaw":
      return <svg {...c}><circle cx="9" cy="8" r="3.2"/><path d="M2 21v-1a5 5 0 0 1 10 0v1"/><path d="M16 11a3 3 0 1 0-2-5.24"/><path d="M15 21v-1a5 5 0 0 1 7-4.58"/></svg>;
    case "city":
      return <svg {...c}><path d="M3 21h18M5 21V7l7-4 7 4v14"/><path d="M9 21v-4h6v4M9 11h.01M15 11h.01"/></svg>;
    case "address":
      return <svg {...c}><path d="M20 10c0 6-8 12-8 12s-8-6-8-12a8 8 0 0 1 16 0Z"/><circle cx="12" cy="10" r="3"/></svg>;
    case "zip":
      return <svg {...c}><rect x="2" y="4" width="20" height="16" rx="2"/><path d="M6 9h6M6 13h8"/></svg>;
    case "country":
      return <svg {...c}><circle cx="12" cy="12" r="10"/><path d="M2 12h20M12 2a15 15 0 0 1 0 20M12 2a15 15 0 0 0 0 20"/></svg>;
    default:
      return <svg {...c}><circle cx="12" cy="12" r="9"/></svg>;
  }
}

function DetailTile({ icon, label, value }: { icon: string; label: string; value: string | null | undefined }) {
  return (
    <div className="flex items-center gap-3">
      <span className="flex h-9 w-9 shrink-0 items-center justify-center text-brand-600">
        <FieldIcon name={icon} />
      </span>
      <div className="min-w-0">
        <div className="text-xs font-semibold text-gray-400">{label}</div>
        <div className="truncate font-semibold text-gray-800">{value || "—"}</div>
      </div>
    </div>
  );
}

function ContactEmailForm({
  contactId,
  email,
  contactName,
  debt,
  totalPaid,
  phone,
  rows,
  onDone,
  onCancel,
}: {
  contactId: number;
  email: string;
  contactName: string;
  debt: number;
  totalPaid: number;
  phone: string;
  rows: StatementRow[];
  onDone: () => void;
  onCancel: () => void;
}) {
  const [to, setTo] = useState(email);
  const [subject, setSubject] = useState("");
  const [content, setContent] = useState("");
  const [isHtml, setIsHtml] = useState(false); // true when a template (HTML) is loaded
  const [showPreview, setShowPreview] = useState(false);
  const [templates, setTemplates] = useState<
    { id: number; name: string; subject: string; html: string; slug: string | null }[]
  >([]);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sent, setSent] = useState(false);

  useEffect(() => {
    api<{ id: number; name: string; subject: string; html: string; slug: string | null }[]>("/api/email-templates")
      .then(setTemplates)
      .catch(() => {});
  }, []);

  // Fill {{name}} / {{amount}} / {{debt}} / {{table}} placeholders with this contact's data.
  const fill = (s: string) =>
    s
      .replace(/\{\{\s*name\s*\}\}/g, contactName)
      .replace(/\{\{\s*(amount|debt)\s*\}\}/g, formatCurrency(debt))
      .replace(/\{\{\s*total_paid\s*\}\}/g, formatCurrency(totalPaid))
      .replace(/\{\{\s*phone\s*\}\}/g, phone)
      .replace(/\{\{\s*date\s*\}\}/g, formatDate(new Date()))
      // {{table}} → full per-category breakdown (committed / paid / debt), like the statement.
      .replace(/\{\{\s*table\s*\}\}/g, buildStatementTable(rows, (n) => formatCurrency(n)));

  function applyTemplate(id: string) {
    const t = templates.find((x) => String(x.id) === id);
    if (!t) return;
    setSubject(fill(t.subject));
    setContent(fill(t.html));
    setIsHtml(true);
    setShowPreview(true);
  }

  async function send(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setSending(true);
    try {
      const payload = isHtml ? { to, subject, html: content } : { to, subject, body: content };
      await api(`/api/contacts/${contactId}/email`, { method: "POST", body: payload });
      setSent(true);
      setTimeout(onDone, 900);
    } catch (err) {
      setError(err instanceof Error ? err.message : "שגיאה בשליחת המייל");
    } finally {
      setSending(false);
    }
  }

  if (sent) {
    return <div className="py-6 text-center text-emerald-600">✅ המייל נשלח ל-{to}</div>;
  }

  return (
    <form onSubmit={send} className="space-y-4">
      {templates.length > 0 && (
        <div>
          <label className="label">תבנית</label>
          <select className="input" defaultValue="" onChange={(e) => e.target.value && applyTemplate(e.target.value)}>
            <option value="">— ללא תבנית (טקסט חופשי) —</option>
            {templates.filter((t) => !t.slug).map((t) => (
              <option key={t.id} value={t.id}>
                {t.name}
              </option>
            ))}
          </select>
        </div>
      )}
      <div>
        <label className="label">אל</label>
        <EmailToInput value={to} onChange={setTo} required />
      </div>
      <div>
        <label className="label">נושא</label>
        <input className="input" value={subject} onChange={(e) => setSubject(e.target.value)} required />
      </div>
      <div>
        <div className="mb-1 flex items-center justify-between">
          <label className="label !mb-0">{isHtml ? "תוכן (HTML)" : "תוכן ההודעה"}</label>
          {isHtml && (
            <button
              type="button"
              className="text-xs font-medium text-brand-600 hover:underline"
              onClick={() => setShowPreview((v) => !v)}
            >
              {showPreview ? "ערוך HTML" : "תצוגה מקדימה"}
            </button>
          )}
        </div>
        {isHtml && showPreview ? (
          <div className="card min-h-[140px] overflow-auto bg-white p-4">
            <div dangerouslySetInnerHTML={{ __html: content }} />
          </div>
        ) : (
          <textarea
            className={`input min-h-[140px] ${isHtml ? "font-mono text-xs" : ""}`}
            dir={isHtml ? "ltr" : "rtl"}
            value={content}
            onChange={(e) => setContent(e.target.value)}
            required
          />
        )}
      </div>
      {error && <p className="text-sm text-red-600">{error}</p>}
      <div className="flex justify-end gap-2 border-t border-slate-100 pt-4">
        <button type="button" className="btn-secondary" onClick={onCancel}>
          ביטול
        </button>
        <button
          type="submit"
          className="btn-primary"
          disabled={sending || !to.trim() || !subject.trim() || !content.trim()}
        >
          {sending ? "שולח…" : "✉️ שלח מייל"}
        </button>
      </div>
    </form>
  );
}

function SimchaForm({
  contactId,
  email,
  defaultName,
  totalPaid,
  phone,
  debt,
  hok,
  onDone,
  onCancel,
}: {
  contactId: number;
  email: string;
  defaultName: string;
  totalPaid: number;
  phone: string;
  debt: number;
  hok: string;
  onDone: () => void;
  onCancel: () => void;
}) {
  const [to, setTo] = useState(email);
  const [name, setName] = useState(defaultName);
  const [occasionSel, setOccasionSel] = useState(SIMCHA_OCCASIONS[0]);
  const [customOccasion, setCustomOccasion] = useState("");
  const [mode, setMode] = useState<"fields" | "html">("fields"); // edit via fields or raw HTML
  const [editedHtml, setEditedHtml] = useState("");
  const [template, setTemplate] = useState(DEFAULT_SIMCHA_TEMPLATE); // editable in תבניות מייל
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sent, setSent] = useState(false);
  const [heb, setHeb] = useState<{ parsha: string | null; month: string; year: string } | null>(null);

  useEffect(() => {
    api<{ html: string; slug: string | null }[]>("/api/email-templates")
      .then((rows) => {
        const t = rows.find((x) => x.slug === "simcha");
        if (t?.html) setTemplate(t.html);
      })
      .catch(() => {});
    // Auto Hebrew date/parsha for the {{parsha}} {{hebrew_month}} {{hebrew_year}} placeholders.
    api<{ parsha: string | null; month: string; year: string }>("/api/hebrew-date")
      .then(setHeb)
      .catch(() => {});
  }, []);

  const occasion = occasionSel === "__custom__" ? customOccasion : occasionSel;
  const generatedHtml = renderSimcha(template, {
    name: name || "—",
    occasion: occasion || "—",
    date: formatDate(new Date()),
    totalPaid: formatCurrency(totalPaid),
    phone,
    debt: formatCurrency(debt),
    parsha: heb?.parsha ?? "",
    month: heb?.month ?? "",
    year: heb?.year ?? "",
    hok,
  });
  const html = mode === "html" ? editedHtml : generatedHtml;

  async function send() {
    setError(null);
    setSending(true);
    try {
      await api(`/api/contacts/${contactId}/email`, {
        method: "POST",
        body: { to, subject: SIMCHA_SUBJECT, html },
      });
      setSent(true);
      setTimeout(onDone, 900);
    } catch (err) {
      setError(err instanceof Error ? err.message : "שגיאה בשליחת המייל");
    } finally {
      setSending(false);
    }
  }

  if (sent) {
    return <div className="py-6 text-center text-emerald-600">✅ הברכה נשלחה ל-{to}</div>;
  }

  return (
    <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
      {/* Form */}
      <div className="space-y-4">
        <div>
          <label className="label">אל</label>
          <EmailToInput value={to} onChange={setTo} />
        </div>
        <div className="flex justify-end">
          {mode === "fields" ? (
            <button
              type="button"
              className="text-xs font-medium text-brand-600 hover:underline"
              onClick={() => {
                setEditedHtml(generatedHtml);
                setMode("html");
              }}
            >
              ✎ ערוך HTML
            </button>
          ) : (
            <button
              type="button"
              className="text-xs font-medium text-brand-600 hover:underline"
              onClick={() => setMode("fields")}
            >
              ← חזרה לשדות
            </button>
          )}
        </div>

        {mode === "fields" ? (
          <>
            <div>
              <label className="label">שם הנמען (כפי שיופיע בברכה)</label>
              <input className="input" value={name} onChange={(e) => setName(e.target.value)} placeholder='הרה"ח … הי"ו' />
            </div>
            <div>
              <label className="label">האירוע</label>
              <select className="input" value={occasionSel} onChange={(e) => setOccasionSel(e.target.value)}>
                {SIMCHA_OCCASIONS.map((o) => (
                  <option key={o} value={o}>
                    {o}
                  </option>
                ))}
                <option value="__custom__">אחר (טקסט חופשי)…</option>
              </select>
              {occasionSel === "__custom__" && (
                <input
                  className="input mt-2"
                  value={customOccasion}
                  onChange={(e) => setCustomOccasion(e.target.value)}
                  placeholder="לרגל שמחת…"
                />
              )}
              <p className="mt-1 text-xs text-slate-400">"בשעה טובה ומוצלחת" יתווסף אוטומטית בשורה שנייה.</p>
            </div>
          </>
        ) : (
          <div>
            <label className="label">HTML</label>
            <textarea
              className="input min-h-[320px] font-mono text-xs"
              dir="ltr"
              value={editedHtml}
              onChange={(e) => setEditedHtml(e.target.value)}
              spellCheck={false}
            />
            <p className="mt-1 text-xs text-slate-400">עריכה ידנית של ה-HTML. "חזרה לשדות" תשחזר מהשדות.</p>
          </div>
        )}
        {error && <p className="text-sm text-red-600">{error}</p>}
        <div className="flex justify-end gap-2 border-t border-slate-100 pt-4">
          <button type="button" className="btn-secondary" onClick={onCancel}>
            ביטול
          </button>
          <button
            type="button"
            className="btn-primary"
            onClick={send}
            disabled={
              sending ||
              !to.trim() ||
              (mode === "fields" ? !name.trim() || !occasion.trim() : !editedHtml.trim())
            }
          >
            {sending ? "שולח…" : "🎉 שלח ברכה"}
          </button>
        </div>
      </div>

      {/* Live preview */}
      <div>
        <label className="label">תצוגה מקדימה</label>
        <div className="overflow-auto rounded-xl border border-slate-200" style={{ maxHeight: "60vh" }}>
          <div dangerouslySetInnerHTML={{ __html: html }} />
        </div>
      </div>
    </div>
  );
}

function StatementForm({
  contactId,
  email,
  contactName,
  rows,
  phone,
  debt,
  onDone,
  onCancel,
}: {
  contactId: number;
  email: string;
  contactName: string;
  rows: StatementRow[];
  phone: string;
  debt: number;
  onDone: () => void;
  onCancel: () => void;
}) {
  const [to, setTo] = useState(email);
  const [template, setTemplate] = useState(DEFAULT_STATEMENT_TEMPLATE); // editable in תבניות מייל
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sent, setSent] = useState(false);

  useEffect(() => {
    api<{ html: string; slug: string | null }[]>("/api/email-templates")
      .then((tmpls) => {
        const t = tmpls.find((x) => x.slug === "statement");
        if (t?.html) setTemplate(t.html);
      })
      .catch(() => {});
  }, []);

  const previewRef = useRef<HTMLDivElement>(null);
  function printPreview() {
    const w = window.open("", "_blank", "width=900,height=700");
    if (!w) return uiAlert("החלון נחסם. אפשר חלונות קופצים כדי להדפיס.");
    w.document.write(`<!doctype html><html dir="rtl" lang="he"><head><meta charset="utf-8"><title>דוח תשלומים</title></head><body>${previewRef.current?.innerHTML ?? ""}</body></html>`);
    w.document.close();
    w.focus();
    setTimeout(() => w.print(), 250);
  }

  const tableHtml = buildStatementTable(rows, (n) => formatCurrency(n));
  const html = renderStatement(template, {
    name: contactName,
    tableHtml,
    date: formatDate(new Date()),
    totalPaid: formatCurrency(rows.reduce((s, r) => s + r.paid, 0)),
    phone,
    debt: formatCurrency(debt),
  });

  async function send() {
    setError(null);
    setSending(true);
    try {
      await api(`/api/contacts/${contactId}/email`, {
        method: "POST",
        // The preview is editable: send exactly what is on screen.
        body: { to, subject: "דוח תשלומים", html: previewRef.current?.innerHTML || html },
      });
      setSent(true);
      setTimeout(onDone, 900);
    } catch (err) {
      setError(err instanceof Error ? err.message : "שגיאה בשליחת המייל");
    } finally {
      setSending(false);
    }
  }

  if (sent) return <div className="py-6 text-center text-emerald-600">✅ הדוח נשלח ל-{to}</div>;
  if (rows.length === 0)
    return <div className="py-6 text-center text-slate-400">אין נתוני תשלומים להצגה לאיש קשר זה.</div>;

  return (
    <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
      <div className="space-y-4">
        <div>
          <label className="label">אל</label>
          <EmailToInput value={to} onChange={setTo} />
        </div>
        <p className="text-sm text-slate-500">
          הדוח מרכז את התשלומים של איש הקשר לפי קטגוריה (שולם / התחייבות / נשאר), ונשלח כמייל מעוצב.
        </p>
        {error && <p className="text-sm text-red-600">{error}</p>}
        <div className="flex justify-end gap-2 border-t border-slate-100 pt-4">
          <button type="button" className="btn-secondary" onClick={onCancel}>
            ביטול
          </button>
          <button type="button" className="btn-primary" onClick={send} disabled={sending || !to.trim()}>
            {sending ? "שולח…" : "📄 שלח דוח"}
          </button>
          <button type="button" className="btn-secondary" onClick={printPreview}>
            🖨 הדפס
          </button>
        </div>
      </div>
      <div>
        <label className="label">תצוגה מקדימה — אפשר ללחוץ ולערוך את הטקסט והשורות לפני שליחה או הדפסה</label>
        <div className="overflow-x-auto rounded-xl border border-slate-200">
          <div
            ref={previewRef}
            contentEditable
            suppressContentEditableWarning
            className="outline-none focus:ring-2 focus:ring-brand-200"
            dangerouslySetInnerHTML={{ __html: html }}
          />
        </div>
      </div>
    </div>
  );
}
