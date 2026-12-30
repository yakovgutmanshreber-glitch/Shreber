"use client";

import { TxNote } from "@/components/SplitNote";
import { confirmDialog, uiAlert } from "@/components/AppDialog";
import { useState, useEffect, useCallback, Fragment } from "react";
import { deleteTransactionEverywhere } from "@/lib/deleteTransaction";
import { api } from "@/lib/client";
import { formatCurrency, formatMoney, formatDate } from "@/lib/format";
import { obligationFigures, type BalanceTx } from "@/lib/obligation-balance";
import { ObligationForm, type ObligationData, type SavedCard } from "@/components/ObligationForm";
import { TransactionForm, type TransactionData } from "@/components/TransactionForm";
import { TxStatusBadge, ConfirmButton, ObligationStatusBadge } from "@/components/ui";
import { ObligationTasksPanel } from "@/components/ObligationTasksPanel";
import { PAYMENT_METHOD, statusLabel } from "@/lib/constants";
import { ReceiptNameFields, EMPTY_RECEIPT, receiptBody, type ReceiptNameValue } from "@/components/ReceiptNameFields";

// A single popup that lets you edit an obligation AND manage every transaction
// belonging to it. Used from the contact profile (and reusable elsewhere).
export function ObligationDetailModal({
  obligation,
  transactions,
  contactId,
  contactCards = [],
  onChanged,
  onClose,
  startWithCharge = false,
}: {
  obligation: ObligationData & { id: number };
  transactions: TransactionData[];
  contactId?: number | null;
  contactCards?: SavedCard[];
  onChanged: () => void; // reload parent data (keeps modal open)
  onClose: () => void; // close the whole popup
  startWithCharge?: boolean; // open the charge panel straight away
}) {
  const [tab, setTab] = useState<"details" | "transactions" | "communications" | "tasks">("details");
  // Which transaction is being added/edited inside the transactions tab.
  const [txEditing, setTxEditing] = useState<"new" | TransactionData | null>(null);
  // Charge-balance panel state.
  const [chargeOpen, setChargeOpen] = useState(startWithCharge);

  // Import existing Kesher transactions into this obligation.
  type KCand = { numTransaction: string; date: string | null; amount: number; currency: number; statusText: string | null; passed: boolean; name: string | null; phone: string | null; known: boolean };
  const [impOpen, setImpOpen] = useState(false);
  const [impFrom, setImpFrom] = useState(() => new Date(Date.now() - 365 * 86400000).toISOString().slice(0, 10));
  const [impTo, setImpTo] = useState(() => new Date().toISOString().slice(0, 10));
  const [impItems, setImpItems] = useState<KCand[] | null>(null);
  const [impSel, setImpSel] = useState<Set<string>>(new Set());
  const [impBusy, setImpBusy] = useState(false);
  async function impSearch() {
    setImpBusy(true);
    setImpItems(null);
    setImpSel(new Set());
    try {
      const r = await api<{ ok: boolean; message?: string; items: KCand[] }>(
        `/api/obligations/${obligation.id}/kesher-transactions?from=${impFrom}&to=${impTo}`,
      );
      if (!r.ok) uiAlert(r.message ?? "שגיאה בשליפה מקשר");
      else setImpItems(r.items);
    } catch (e) {
      uiAlert(e instanceof Error ? e.message : "שגיאה");
    } finally {
      setImpBusy(false);
    }
  }
  // Split one payment between two categories.
  const [splitTx, setSplitTx] = useState<{ id: number; total: number; currency: number } | null>(null);
  const [splitAmount, setSplitAmount] = useState("");
  const [splitCat, setSplitCat] = useState("");
  const [splitCats, setSplitCats] = useState<{ id: number; mainCategory: string; category: string }[]>([]);
  const [splitBusy, setSplitBusy] = useState(false);
  async function openSplit(t: { id?: number; amount?: number | string; currency?: number }) {
    setSplitAmount("");
    setSplitCat("");
    setSplitTx({ id: t.id!, total: Number(t.amount), currency: t.currency ?? 1 });
    if (!splitCats.length) setSplitCats(await api<typeof splitCats>("/api/categories").catch(() => []));
  }
  async function doSplit() {
    if (!splitTx) return;
    setSplitBusy(true);
    try {
      await api(`/api/transactions/${splitTx.id}/split`, {
        method: "POST",
        body: { amount: Number(splitAmount), categoryId: Number(splitCat) },
      });
      setSplitTx(null);
      onChanged();
    } catch (e) {
      uiAlert(e instanceof Error ? e.message : "שגיאה");
    } finally {
      setSplitBusy(false);
    }
  }
  const [impRef, setImpRef] = useState("");
  async function impByRef() {
    if (!impRef.trim()) return;
    setImpBusy(true);
    try {
      const r = await api<{ attached: number }>(`/api/obligations/${obligation.id}/kesher-transactions`, {
        method: "POST",
        body: { reference: impRef.trim() },
      });
      uiAlert(`יובאו ${r.attached} עסקאות`);
      setImpRef("");
      setImpOpen(false);
      onChanged();
    } catch (e) {
      uiAlert(e instanceof Error ? e.message : "שגיאה");
    } finally {
      setImpBusy(false);
    }
  }
  async function impAttach() {
    if (!impSel.size) return;
    setImpBusy(true);
    try {
      const r = await api<{ attached: number }>(`/api/obligations/${obligation.id}/kesher-transactions`, {
        method: "POST",
        body: { from: impFrom, to: impTo, numTransactions: [...impSel] },
      });
      uiAlert(`יובאו ${r.attached} עסקאות`);
      setImpOpen(false);
      setImpItems(null);
      onChanged();
    } catch (e) {
      uiAlert(e instanceof Error ? e.message : "שגיאה");
    } finally {
      setImpBusy(false);
    }
  }
  const [chargeCardId, setChargeCardId] = useState<number | "">(
    contactCards.find((c) => c.isDefault)?.id ?? contactCards[0]?.id ?? "",
  );
  const [chargeBusy, setChargeBusy] = useState(false);
  const [chargeError, setChargeError] = useState<string | null>(null);
  const [chargeReceipt, setChargeReceipt] = useState<ReceiptNameValue>(EMPTY_RECEIPT);
  // Charge-the-balance card: pick a saved card OR enter a new one (tokenized).
  const [chargeMode, setChargeMode] = useState<"existing" | "new">(contactCards.length > 0 ? "existing" : "new");
  const [chargeCard, setChargeCard] = useState({ cardNumber: "", cardExpiry: "", cvv: "", cardHolder: "", cardBrand: "", saveCard: true });
  // Amount to charge (defaults to the balance when the panel opens; editable).
  const [chargeAmount, setChargeAmount] = useState("");

  // Move to הכנסות — unlink this obligation from its contact (becomes standalone).
  const oblContactId = (obligation as { contactId?: number | null }).contactId ?? contactId ?? null;
  const [unlinkBusy, setUnlinkBusy] = useState(false);
  async function moveToIncome() {
    if (!(await confirmDialog("להעביר את ההתחייבות להכנסות? השיוך לאיש הקשר יבוטל והיא תהפוך לרשומה עצמאית."))) return;
    setUnlinkBusy(true);
    try {
      await api(`/api/obligations/${obligation.id}`, { method: "PATCH", body: { contactId: null, localOnly: true } });
      onClose();
    } finally {
      setUnlinkBusy(false);
    }
  }

  // Pause / resume (מושהה) — syncs the status to Kesher, with an optional "עד תאריך".
  const [pauseOpen, setPauseOpen] = useState(false);
  const [pauseDate, setPauseDate] = useState("");
  const [pauseBusy, setPauseBusy] = useState(false);
  const [pauseError, setPauseError] = useState<string | null>(null);
  const isPaused = obligation.status === "paused";
  const pausedTill = (obligation as { pausedTill?: string | null }).pausedTill ?? null;
  async function setPaused(paused: boolean) {
    setPauseBusy(true);
    setPauseError(null);
    try {
      await api(`/api/obligations/${obligation.id}`, {
        method: "PATCH",
        body: {
          status: paused ? "paused" : "active",
          pausedTill: paused ? pauseDate || null : null,
          localOnly: false, // also update the hok in Kesher
        },
      });
      setPauseOpen(false);
      onChanged();
    } catch (e) {
      setPauseError(e instanceof Error ? e.message : "שגיאה");
    } finally {
      setPauseBusy(false);
    }
  }

  // Manual re-assignment of a payment that came straight from Kesher.
  const [reassign, setReassign] = useState<{
    txId: number;
    total: number;
    debts: { id: number; label: string; balance: number }[];
  } | null>(null);
  async function openReassign(txId: number) {
    try {
      const r = await api<{ total: number; debts: { id: number; label: string; balance: number }[] }>(
        `/api/transactions/${txId}/reassign`,
      );
      if (r.debts.length === 0) return uiAlert("אין לתורם חובות פתוחים לשייך אליהם");
      setReassign({ txId, ...r });
    } catch (e) {
      uiAlert(e instanceof Error ? e.message : "שגיאה");
    }
  }
  async function doReassign(targetId: number) {
    if (!reassign) return;
    try {
      await api(`/api/transactions/${reassign.txId}/reassign`, { method: "POST", body: { targetObligationId: targetId } });
      setReassign(null);
      onChanged();
    } catch (e) {
      uiAlert(e instanceof Error ? e.message : "שגיאה");
    }
  }

  // Take this (finished) obligation's payments off one of the contact's open debts.
  const [applyDebts, setApplyDebts] = useState<{ id: number; label: string; balance: number }[] | null>(null);
  async function openApplyDebts() {
    try {
      const d = await api<{ id: number; label: string; balance: number }[]>(
        `/api/obligations/${obligation.id}/apply-to-debts?contactId=${oblContactId}`,
      );
      if (d.length === 0) return uiAlert("לאיש הקשר אין חובות פתוחים");
      setApplyDebts(d);
    } catch (e) {
      uiAlert(e instanceof Error ? e.message : "שגיאה");
    }
  }
  async function doApplyDebts(targetId?: number) {
    if (!(await confirmDialog("התשלומים של ההתחייבות הזו יורדו מהחוב, וההתחייבות עצמה תימחק מהרשימה (העסקאות נשמרות). להמשיך?"))) return;
    try {
      const r = await api<{ applied: number }>(`/api/obligations/${obligation.id}/apply-to-debts`, {
        method: "POST",
        body: { contactId: oblContactId, targetObligationId: targetId },
      });
      setApplyDebts(null);
      uiAlert(`ירדו מחובות איש הקשר ${r.applied.toLocaleString("he-IL")} ₪`);
      onChanged();
      onClose();
    } catch (e) {
      uiAlert(e instanceof Error ? e.message : "שגיאה");
    }
  }

  const [openTx, setOpenTx] = useState<number | null>(null);

  async function deleteTransaction(id: number) {
    if (!(await deleteTransactionEverywhere(id))) return;
    onChanged();
  }

  const handled = Boolean((obligation as { handled?: boolean }).handled);
  const [handledBusy, setHandledBusy] = useState(false);
  async function toggleHandled() {
    setHandledBusy(true);
    try {
      await api(`/api/obligations/${obligation.id}`, { method: "PATCH", body: { handled: !handled } });
      onChanged();
    } finally {
      setHandledBusy(false);
    }
  }

  // Delete panel state.
  const isKesher = Boolean(obligation.kesherObligationReference);
  // A one-time charge has no hok in Kesher, only transactions — cancelling those
  // is part of "בטל בקשר" too.
  const hasKesherTx = transactions.some((t) => Boolean((t as { kesherNumTransaction?: string | null }).kesherNumTransaction));
  const kesherSide = isKesher || hasKesherTx;
  const hasCard = Boolean((obligation as { creditCardId?: number | null }).creditCardId);
  const [delOpen, setDelOpen] = useState(false);
  const [cancelInKesher, setCancelInKesher] = useState(false); // default: system-only
  const [removeCard, setRemoveCard] = useState(false); // default: keep card
  const [delBusy, setDelBusy] = useState(false);
  const [delError, setDelError] = useState<string | null>(null);

  // Change card in-system: type the new card → GetToken tokenizes → swap the hok.
  const [cardOpen, setCardOpen] = useState(false);
  const [ccard, setCcard] = useState({ cardNumber: "", expiry: "", cvv: "", holderName: "" });
  const [cardBusy, setCardBusy] = useState(false);
  const [cardError, setCardError] = useState<string | null>(null);
  // Read-only: ask Kesher whether it knows this hok's reference.
  const [check, setCheck] = useState<{
    reference: string;
    summary: Record<string, string | null> | null;
    ok: boolean;
    code: number | string | null;
    message: string | null;
    mentionsReference: boolean;
    raw: string;
  } | null>(null);
  const [checkBusy, setCheckBusy] = useState(false);
  async function checkInKesher() {
    setCheckBusy(true);
    try {
      const r = await api<NonNullable<typeof check> & { methodFixed?: unknown }>(`/api/obligations/${obligation.id}/kesher-check`);
      setCheck(r);
      if (r.methodFixed) onChanged(); // the payment method was corrected from Kesher
    } catch (e) {
      uiAlert(e instanceof Error ? e.message : "שגיאה");
    } finally {
      setCheckBusy(false);
    }
  }

  async function submitChangeCard() {
    setCardBusy(true);
    setCardError(null);
    try {
      await api(`/api/obligations/${obligation.id}/change-card`, { method: "POST", body: ccard });
      setCardOpen(false);
      setCcard({ cardNumber: "", expiry: "", cvv: "", holderName: "" });
      onChanged();
    } catch (e) {
      setCardError(e instanceof Error ? e.message : "שגיאה");
    } finally {
      setCardBusy(false);
    }
  }

  async function deleteObligation(refund = false) {
    setDelBusy(true);
    setDelError(null);
    try {
      const params = new URLSearchParams({
        kesherCancel: String(kesherSide && cancelInKesher),
        removeCard: String(removeCard),
        refund: String(refund),
      });
      await api(`/api/obligations/${obligation.id}?${params.toString()}`, { method: "DELETE" });
      onClose();
    } catch (e) {
      const msg = e instanceof Error ? e.message : "שגיאה";
      if (!refund && msg.includes("אפשר לזכות") && (await confirmDialog(`${msg}\n\nלזכות את הלקוח (הכסף יוחזר לכרטיס) ולמחוק את ההתחייבות?`))) {
        setDelBusy(false);
        return deleteObligation(true);
      }
      setDelError(msg);
    } finally {
      setDelBusy(false);
    }
  }

  const total = transactions.reduce((s, t) => s + Number(t.amount ?? 0), 0);
  const recurringAmount = Number((obligation as { recurringAmount?: number }).recurringAmount ?? 0);
  // Everything is shown in ₪ (the obligation at its commitment-day rate, each
  // payment at its own day's rate); the original currency stays beside it.
  const fig = obligationFigures(
    {
      recurringAmount,
      currency: (obligation as { currency?: number }).currency,
      exchangeRate: (obligation as { exchangeRate?: number | string | null }).exchangeRate,
      amountIls: (obligation as { amountIls?: number | string | null }).amountIls,
    },
    transactions as unknown as BalanceTx[],
  );
  const paid = fig.paidIls; // ₪
  const balance = fig.balanceIls; // ₪
  const balanceOrig = fig.balanceOrig; // in the obligation's own currency (for charging)
  // Opened straight into the charge panel (e.g. from תרומות מיוחדות): prefill the balance.
  useEffect(() => {
    if (startWithCharge && balanceOrig > 0) setChargeAmount((c) => c || String(Math.round(balanceOrig * 100) / 100));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  // The obligation's own currency (USD hoks show $ paid/balance, not ₪).
  const oblCurrency = Number((obligation as { currency?: number }).currency ?? 1);
  // --- rich summary header values ---
  const numPayments = Number((obligation as { numPayments?: number }).numPayments ?? 9999);
  const chargeType = (obligation as { chargeType?: string }).chargeType ?? "recurring";
  const chargeTypeLabel =
    chargeType === "installments" ? "תשלומים" : chargeType === "onetime" ? "חד פעמי" : "הוראת קבע";
  const categoryName =
    (obligation as { category?: { category?: string } }).category?.category ??
    (((obligation as { kind?: string }).kind === "expense") ? "הוצאה" : "הכנסה");
  const paymentLabel = statusLabel(PAYMENT_METHOD, obligation.paymentMethod);
  const remaining = numPayments === 9999 ? null : fig.balanceIls;
  const isDebt = obligation.paymentMethod === "cash" && remaining != null && remaining > 0;
  const isPaidUp = remaining != null && remaining <= 0;

  async function chargeBalance() {
    setChargeError(null);
    const amt = Number(chargeAmount);
    if (!amt || amt <= 0) {
      setChargeError("יש להזין סכום לחיוב");
      return;
    }
    if (chargeMode === "existing" && !chargeCardId) {
      setChargeError("יש לבחור כרטיס");
      return;
    }
    if (chargeMode === "new" && !chargeCard.cardNumber.trim()) {
      setChargeError("יש להזין מספר כרטיס");
      return;
    }
    setChargeBusy(true);
    try {
      await api(`/api/obligations/${obligation.id}/charge-balance`, {
        method: "POST",
        body: {
          ...receiptBody(chargeReceipt),
          ...(chargeMode === "existing"
            ? { cardId: chargeCardId, amount: amt }
            : {
                amount: amt,
                cardNumber: chargeCard.cardNumber,
                cardExpiry: chargeCard.cardExpiry,
                cvv: chargeCard.cvv,
                cardHolder: chargeCard.cardHolder,
                cardBrand: chargeCard.cardBrand,
                saveCard: chargeCard.saveCard,
              }),
        },
      });
      setChargeOpen(false);
      onChanged();
    } catch (e) {
      setChargeError(e instanceof Error ? e.message : "שגיאה");
    } finally {
      setChargeBusy(false);
    }
  }

  return (
    <div>
      {check && (
        <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/40 p-4" onClick={() => setCheck(null)}>
          <div className="w-full max-w-lg rounded-2xl bg-white p-5 shadow-xl" onClick={(e) => e.stopPropagation()}>
            <h3 className="mb-2 text-base font-bold">בדיקה בקשר — אסמכתא {check.reference}</h3>
            <p className={`mb-2 text-sm font-semibold ${check.mentionsReference ? "text-emerald-700" : "text-amber-700"}`}>
              {check.mentionsReference ? "✓ קשר מכירה את האסמכתא הזו" : "קשר לא החזירה את האסמכתא הזו בתשובה"}
            </p>
            {check.summary && (
              <div className="mb-3 grid grid-cols-2 gap-x-4 gap-y-1 rounded-lg bg-gray-50 p-3 text-sm">
                <div>סטטוס: <b>{check.summary.status ?? "—"}</b> ({check.summary.statusId ?? "—"})</div>
                <div>סכום: <b>{check.summary.sum ?? "—"}</b></div>
                <div>יום חיוב: <b>{check.summary.day ?? "—"}</b></div>
                <div>תשלומים: <b>{check.summary.payments ?? "—"}</b> (עברו {check.summary.passed ?? "0"})</div>
                <div>התחלה: <b>{check.summary.startDate ?? "—"}</b></div>
                <div>סיום: <b>{check.summary.endDate ?? "—"}</b></div>
                <div className="col-span-2">הערה: {check.summary.comment ?? "—"}</div>
              </div>
            )}
            <p className="mb-2 text-xs text-gray-500">
              קוד: {String(check.code ?? "—")} {check.message ? `· ${check.message}` : ""}
            </p>
            <div className="mb-1 text-xs text-gray-500">התשובה של קשר (בלי פרטי גישה):</div>
            <pre dir="ltr" className="max-h-64 overflow-auto whitespace-pre-wrap break-all rounded-lg bg-gray-50 p-2 text-xs">
              {check.raw}
            </pre>
            <div className="mt-3 text-left">
              <button className="btn-secondary" onClick={() => setCheck(null)}>
                סגור
              </button>
            </div>
          </div>
        </div>
      )}
      {splitTx && (
        <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/40 p-4" onClick={() => setSplitTx(null)}>
          <div className="w-full max-w-md rounded-2xl bg-white p-5 shadow-xl" onClick={(e) => e.stopPropagation()}>
            <h3 className="mb-1 text-base font-bold">חלק עסקה לשתי קטגוריות</h3>
            <p className="mb-3 text-sm text-gray-500">
              העסקה ({formatCurrency(splitTx.total, splitTx.currency)}) נשארת בקטגוריה הנוכחית בסכום שיישאר, והסכום שתזין עובר לקטגוריה השנייה.
            </p>
            <label className="label">סכום שעובר לקטגוריה השנייה</label>
            <input
              className="input mb-1"
              inputMode="decimal"
              dir="ltr"
              value={splitAmount}
              onChange={(e) => setSplitAmount(e.target.value.replace(/[^\d.]/g, ""))}
            />
            {Number(splitAmount) > 0 && Number(splitAmount) < splitTx.total && (
              <p className="mb-2 text-xs text-gray-500">
                יישאר בקטגוריה הנוכחית: {formatCurrency(Math.round((splitTx.total - Number(splitAmount)) * 100) / 100, splitTx.currency)}
              </p>
            )}
            <label className="label mt-2">הקטגוריה השנייה</label>
            <select className="input" value={splitCat} onChange={(e) => setSplitCat(e.target.value)}>
              <option value="">— בחר קטגוריה —</option>
              {splitCats.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.mainCategory} › {c.category}
                </option>
              ))}
            </select>
            <div className="mt-4 flex gap-2">
              <button
                className="btn-primary"
                disabled={splitBusy || !(Number(splitAmount) > 0 && Number(splitAmount) < splitTx.total) || !splitCat}
                onClick={doSplit}
              >
                {splitBusy ? "מחלק…" : "חלק"}
              </button>
              <button className="btn-secondary" onClick={() => setSplitTx(null)}>
                ביטול
              </button>
            </div>
          </div>
        </div>
      )}
      {reassign && (
        <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/40 p-4" onClick={() => setReassign(null)}>
          <div className="w-full max-w-md rounded-2xl bg-white p-5 shadow-xl" onClick={(e) => e.stopPropagation()}>
            <h3 className="mb-1 text-base font-bold">שנה שיוך תשלום</h3>
            <p className="mb-3 text-sm text-gray-500">
              התשלום ({formatCurrency(reassign.total)}) יכסה קודם את החוב שתבחר, והיתרה תתחלק על שאר החובות מהישן לחדש.
            </p>
            <div className="max-h-72 space-y-2 overflow-auto">
              {reassign.debts.map((d) => (
                <button
                  key={d.id}
                  className="flex w-full items-center justify-between rounded-xl border border-gray-200 px-3 py-2 text-right text-sm hover:border-brand-400 hover:bg-brand-50"
                  onClick={() => doReassign(d.id)}
                >
                  <span>{d.label}</span>
                  <span className="text-gray-500">חוב {formatCurrency(d.balance)}</span>
                </button>
              ))}
            </div>
            <div className="mt-3 text-left">
              <button className="btn-secondary" onClick={() => setReassign(null)}>
                ביטול
              </button>
            </div>
          </div>
        </div>
      )}
      {applyDebts && (
        <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/40 p-4" onClick={() => setApplyDebts(null)}>
          <div className="w-full max-w-md rounded-2xl bg-white p-5 shadow-xl" onClick={(e) => e.stopPropagation()}>
            <h3 className="mb-1 text-base font-bold">הורד מחוב קיים</h3>
            <p className="mb-3 text-sm text-gray-500">בחר את החוב שהתשלום יכסה קודם. היתרה, אם יש, תכסה את שאר החובות מהישן לחדש.</p>
            <div className="max-h-72 space-y-2 overflow-auto">
              <button
                className="flex w-full items-center justify-between rounded-xl border border-gray-200 px-3 py-2 text-right text-sm hover:border-brand-400 hover:bg-brand-50"
                onClick={() => doApplyDebts()}
              >
                <span>החוב הוותיק ביותר קודם</span>
              </button>
              {applyDebts.map((d) => (
                <button
                  key={d.id}
                  className="flex w-full items-center justify-between rounded-xl border border-gray-200 px-3 py-2 text-right text-sm hover:border-brand-400 hover:bg-brand-50"
                  onClick={() => doApplyDebts(d.id)}
                >
                  <span>{d.label}</span>
                  <span className="text-gray-500">חוב {formatCurrency(d.balance)}</span>
                </button>
              ))}
            </div>
            <div className="mt-3 text-left">
              <button className="btn-secondary" onClick={() => setApplyDebts(null)}>
                ביטול
              </button>
            </div>
          </div>
        </div>
      )}
      {/* מטופל toggle + delete + change card */}
      <div className="mb-3 flex items-center justify-between gap-2">
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            onClick={() => setDelOpen((v) => !v)}
            className="rounded-full border border-red-200 bg-white px-4 py-1.5 text-sm font-medium text-red-600 hover:bg-red-50"
          >
            🗑 מחק התחייבות
          </button>
          {isKesher && (
            <button
              type="button"
              onClick={() => setCardOpen((v) => !v)}
              className="rounded-full border border-brand-200 bg-white px-4 py-1.5 text-sm font-medium text-brand-600 hover:bg-brand-50"
            >
              💳 החלף כרטיס
            </button>
          )}
          {isKesher && (
            <button
              type="button"
              onClick={checkInKesher}
              disabled={checkBusy}
              className="rounded-full border border-gray-200 bg-white px-4 py-1.5 text-sm font-medium text-gray-600 hover:bg-gray-50"
            >
              {checkBusy ? "בודק…" : "🔎 בדוק בקשר"}
            </button>
          )}
          {oblContactId != null && obligation.status === "finished" && transactions.length > 0 && (
            <button
              type="button"
              onClick={openApplyDebts}
              className="rounded-full border border-amber-300 bg-white px-4 py-1.5 text-sm font-medium text-amber-700 hover:bg-amber-50"
            >
              ⬇ הורד מחוב קיים
            </button>
          )}
          {oblContactId != null && (
            <button
              type="button"
              onClick={moveToIncome}
              disabled={unlinkBusy}
              className="rounded-full border border-emerald-300 bg-white px-4 py-1.5 text-sm font-medium text-emerald-700 hover:bg-emerald-50"
            >
              {unlinkBusy ? "מעביר…" : "→ העבר להכנסות"}
            </button>
          )}
          {isPaused ? (
            <button
              type="button"
              onClick={() => setPaused(false)}
              disabled={pauseBusy}
              className="rounded-full border border-green-300 bg-green-50 px-4 py-1.5 text-sm font-medium text-green-700 hover:bg-green-100"
            >
              {pauseBusy ? "מפעיל…" : "▶ הפעל מחדש"}
            </button>
          ) : (
            obligation.status !== "cancelled" &&
            obligation.status !== "finished" && (
              <button
                type="button"
                onClick={() => setPauseOpen((v) => !v)}
                className="rounded-full border border-amber-300 bg-white px-4 py-1.5 text-sm font-medium text-amber-700 hover:bg-amber-50"
              >
                ⏸ השהה
              </button>
            )
          )}
        </div>
        <button
          type="button"
          onClick={toggleHandled}
          disabled={handledBusy}
          className={`rounded-full border px-4 py-1.5 text-sm font-medium transition-colors ${
            handled
              ? "border-green-600 bg-green-600 text-white hover:bg-green-700"
              : "border-gray-300 bg-white text-gray-600 hover:bg-gray-50"
          }`}
        >
          {handled ? "✓ טופל" : "סמן כטופל"}
        </button>
      </div>

      {delOpen && (
        <div className="mb-4 rounded-xl border border-red-200 bg-red-50/50 p-4">
          <div className="mb-2 text-sm font-semibold text-red-700">מחיקת ההתחייבות</div>
          {kesherSide ? (
            <div className="space-y-2 text-sm text-gray-700">
              <label className="flex items-start gap-2">
                <input
                  type="radio"
                  className="mt-1"
                  checked={!cancelInKesher}
                  onChange={() => setCancelInKesher(false)}
                />
                <span>
                  <b>הסר מהמערכת בלבד</b> — ההוראה תישאר <b>פעילה בקשר</b> ותמשיך להתחייב שם.
                </span>
              </label>
              <label className="flex items-start gap-2">
                <input
                  type="radio"
                  className="mt-1"
                  checked={cancelInKesher}
                  onChange={() => setCancelInKesher(true)}
                />
                <span>
                  <b>בטל בקשר וגם הסר מהמערכת</b> — ההוראה תבוטל בקשר (תפסיק לחייב), והחיובים שלה יבוטלו או יזוכו בקשר, בלי צורך לבטל כל עסקה בנפרד.
                </span>
              </label>
            </div>
          ) : (
            <p className="text-sm text-gray-600">ההתחייבות תוסר מהמערכת.</p>
          )}

          {hasCard && (
            <label className="mt-3 flex items-center gap-2 text-sm text-gray-700">
              <input type="checkbox" checked={removeCard} onChange={(e) => setRemoveCard(e.target.checked)} />
              מחק גם את הכרטיס מאיש הקשר (אם לא בשימוש בהתחייבות אחרת)
            </label>
          )}

          {delError && <p className="mt-2 text-xs text-red-600">{delError}</p>}
          <div className="mt-3 flex justify-end gap-2">
            <button className="btn-secondary !py-1.5 text-sm" onClick={() => setDelOpen(false)}>
              ביטול
            </button>
            <button className="btn-danger !py-1.5 text-sm" onClick={() => deleteObligation()} disabled={delBusy}>
              {delBusy ? "מוחק…" : "מחק"}
            </button>
          </div>
        </div>
      )}

      {cardOpen && (
        <div className="mb-4 rounded-xl border border-brand-100 bg-brand-50/40 p-4">
          <div className="mb-2 text-sm font-semibold text-brand-700">💳 החלפת כרטיס אשראי בהוראה</div>
          <p className="mb-3 rounded-lg bg-blue-50 px-3 py-2 text-xs text-blue-700">
            הזן את הכרטיס החדש. הוא נשלח לקשר לאסימון (טוקן) — <b>ללא חיוב</b>. מספר הכרטיס אינו נשמר
            במערכת, רק הטוקן. ההוראה תעודכן לכרטיס החדש בקשר.
          </p>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div className="col-span-2">
              <label className="label">מספר כרטיס</label>
              <input
                className="input"
                inputMode="numeric"
                dir="ltr"
                value={ccard.cardNumber}
                onChange={(e) => setCcard((c) => ({ ...c, cardNumber: e.target.value }))}
              />
            </div>
            <div>
              <label className="label">תוקף (MMYY)</label>
              <input
                className="input"
                dir="ltr"
                placeholder="1228"
                maxLength={4}
                value={ccard.expiry}
                onChange={(e) => setCcard((c) => ({ ...c, expiry: e.target.value.replace(/\D/g, "").slice(0, 4) }))}
              />
            </div>
            <div>
              <label className="label">CVV (לא חובה)</label>
              <input
                className="input"
                dir="ltr"
                inputMode="numeric"
                maxLength={4}
                value={ccard.cvv}
                onChange={(e) => setCcard((c) => ({ ...c, cvv: e.target.value.replace(/\D/g, "").slice(0, 4) }))}
              />
            </div>
            <div className="col-span-2">
              <label className="label">שם בעל הכרטיס</label>
              <input
                className="input"
                value={ccard.holderName}
                onChange={(e) => setCcard((c) => ({ ...c, holderName: e.target.value }))}
              />
            </div>
          </div>
          {cardError && <p className="mt-2 text-xs text-red-600">{cardError}</p>}
          <div className="mt-3 flex justify-end gap-2">
            <button className="btn-secondary !py-1.5 text-sm" onClick={() => setCardOpen(false)}>
              ביטול
            </button>
            <button
              className="btn-primary !py-1.5 text-sm"
              onClick={submitChangeCard}
              disabled={cardBusy || ccard.cardNumber.replace(/\D/g, "").length < 8 || ccard.expiry.length !== 4}
            >
              {cardBusy ? "מחליף…" : "החלף כרטיס"}
            </button>
          </div>
        </div>
      )}

      {pauseOpen && !isPaused && (
        <div className="mb-4 rounded-xl border border-amber-200 bg-amber-50/50 p-4">
          <div className="mb-2 text-sm font-semibold text-amber-800">⏸ השהיית ההתחייבות (מושהה)</div>
          <p className="mb-3 text-xs text-amber-700">
            הגבייה תיפסק. {isKesher ? "ההוראה תושהה גם בקשר. " : ""}ניתן לקבוע תאריך שבו הגבייה תתחדש
            אוטומטית, או להשאיר ריק להשהיה עד הפעלה ידנית.
          </p>
          <div className="flex flex-wrap items-end gap-3">
            <div>
              <label className="label">השהה עד תאריך (לא חובה)</label>
              <input
                type="date"
                className="input max-w-[12rem]"
                value={pauseDate}
                onChange={(e) => setPauseDate(e.target.value)}
              />
            </div>
            <button className="btn-secondary !py-1.5 text-sm" onClick={() => setPauseOpen(false)} disabled={pauseBusy}>
              ביטול
            </button>
            <button
              className="rounded-lg bg-amber-500 px-4 py-1.5 text-sm font-semibold text-white hover:bg-amber-600 disabled:opacity-60"
              onClick={() => setPaused(true)}
              disabled={pauseBusy}
            >
              {pauseBusy ? "משהה…" : "אשר השהיה"}
            </button>
          </div>
          {pauseError && <p className="mt-2 text-xs text-red-600">{pauseError}</p>}
        </div>
      )}

      {isPaused && (
        <div className="mb-4 rounded-xl border border-amber-200 bg-amber-50/50 px-4 py-2 text-sm text-amber-800">
          ⏸ ההתחייבות מושהית{pausedTill ? ` עד ${formatDate(String(pausedTill))}` : ""}.
          {pauseError && <span className="mr-2 text-xs text-red-600">{pauseError}</span>}
        </div>
      )}

      {/* Tabs */}
      <div className="mb-4 flex flex-wrap gap-2">
        <TabBtn active={tab === "details"} onClick={() => setTab("details")}>
          פרטים ועסקאות ({transactions.length})
        </TabBtn>
        <TabBtn active={tab === "communications"} onClick={() => setTab("communications")}>
          שיחות
        </TabBtn>
        <TabBtn active={tab === "tasks"} onClick={() => setTab("tasks")}>
          משימות
        </TabBtn>
      </div>

      {tab === "tasks" ? (
        <ObligationTasksPanel obligationId={obligation.id} />
      ) : tab === "communications" ? (
        <CommunicationsSection obligationId={obligation.id} />
      ) : (
        <div className="grid gap-6 lg:grid-cols-2">
          <ObligationForm
            obligation={obligation}
            fixedContactId={contactId ?? undefined}
            fixedKind={(obligation.kind as "income" | "expense") ?? "income"}
            categoryScope={contactId != null ? "contact" : ((obligation.kind as string) === "expense" ? "expense" : "income")}
            contactCards={contactCards}
            onSaved={onChanged}
            onCancel={onClose}
          />
          <div className="border-t border-gray-200 pt-5 lg:border-t-0 lg:border-r lg:pr-6 lg:pt-0">
          {txEditing ? (
        <div>
          <button
            className="mb-3 text-sm text-brand-600 hover:underline"
            onClick={() => setTxEditing(null)}
          >
            ← חזרה לרשימת העסקאות
          </button>
          <TransactionForm
            transaction={txEditing === "new" ? undefined : txEditing}
            fixedContactId={contactId ?? undefined}
            fixedObligationId={obligation.id}
            contactCards={contactCards}
            fixedKind={(obligation.kind as "income" | "expense") ?? undefined}
            onSaved={() => {
              setTxEditing(null);
              onChanged();
            }}
            onCancel={() => setTxEditing(null)}
          />
        </div>
      ) : (
        <div>
          <div className="mb-3 flex items-center justify-between">
            <span className="text-sm text-gray-500">
              {oblCurrency !== 1 && (
                <>
                  סכום: <b className="text-gray-700">{formatCurrency(fig.totalIls)}</b>{" "}
                  <span className="text-xs text-gray-400">({formatCurrency(fig.totalOrig, oblCurrency)})</span>
                  {" · "}
                </>
              )}
              {paid > 0 ? (
                <>
                  נגבה: <b className="text-green-700">{formatCurrency(paid)}</b>
                </>
              ) : (
                <span className="text-gray-400">עדיין לא נגבה</span>
              )}
              {balance > 0 && (
                <>
                  {" · "}יתרה: <b className="text-amber-600">{formatCurrency(balance)}</b>
                  {oblCurrency !== 1 && (
                    <span className="text-xs text-gray-400"> ({formatCurrency(balanceOrig, oblCurrency)})</span>
                  )}
                </>
              )}
            </span>
            <div className="flex gap-2">
              <button
                className="btn-secondary !py-1.5 text-xs"
                onClick={() =>
                  setChargeOpen((v) => {
                    const next = !v;
                    if (next) setChargeAmount(balanceOrig > 0 ? String(Math.round(balanceOrig * 100) / 100) : "");
                    return next;
                  })
                }
              >
                💳 חייב בכרטיס
              </button>
              <button className="btn-secondary !py-1.5 text-xs" onClick={() => setTxEditing("new")}>
                + עסקה
              </button>
              <button className="btn-secondary !py-1.5 text-xs" onClick={() => setImpOpen((v) => !v)}>
                🔗 ייבוא עסקה מקשר
              </button>
            </div>
          </div>

          {impOpen && (
            <div className="mb-3 rounded-xl border border-brand-100 bg-brand-50/40 p-3">
              <div className="mb-3 border-b border-brand-100 pb-3">
                <label className="label">ייבוא לפי אסמכתא (או מספר עסקה) מקשר</label>
                <div className="flex items-center gap-2">
                  <input
                    className="input max-w-[14rem]"
                    dir="ltr"
                    placeholder="הדבק אסמכתא"
                    value={impRef}
                    onChange={(e) => setImpRef(e.target.value)}
                    onKeyDown={(e) => e.key === "Enter" && impByRef()}
                  />
                  <button className="btn-primary !py-1.5 text-sm" disabled={impBusy || !impRef.trim()} onClick={impByRef}>
                    {impBusy ? "מייבא…" : "ייבא"}
                  </button>
                </div>
                <p className="mt-1 text-xs text-gray-500">כל העסקאות ב״קשר״ עם האסמכתא הזאת יירשמו בהתחייבות זו.</p>
              </div>
              <div className="mb-2 text-xs font-semibold text-gray-500">או חיפוש לפי תאריכים</div>
              <div className="mb-2 flex flex-wrap items-end gap-2">
                <div>
                  <label className="label">מתאריך</label>
                  <input type="date" className="input !w-auto" value={impFrom} onChange={(e) => setImpFrom(e.target.value)} />
                </div>
                <div>
                  <label className="label">עד תאריך</label>
                  <input type="date" className="input !w-auto" value={impTo} onChange={(e) => setImpTo(e.target.value)} />
                </div>
                <button className="btn-primary !py-1.5 text-sm" disabled={impBusy} onClick={impSearch}>
                  {impBusy && !impItems ? "מחפש…" : "חפש בקשר"}
                </button>
              </div>
              <p className="mb-2 text-xs text-gray-500">
                מוצגות עסקאות מקשר של איש הקשר (לפי טלפון או מזהה לקוח) שעוד לא שייכות להתחייבות כלשהי.
              </p>
              {impItems && impItems.length === 0 && <p className="text-sm text-gray-400">לא נמצאו עסקאות מתאימות בטווח.</p>}
              {impItems && impItems.length > 0 && (
                <>
                  <div className="max-h-64 overflow-y-auto rounded-lg border border-gray-100 bg-white">
                    {impItems.map((t) => (
                      <label key={t.numTransaction} className="flex cursor-pointer items-center gap-3 border-b border-gray-50 px-3 py-2 text-sm last:border-0 hover:bg-gray-50">
                        <input
                          type="checkbox"
                          checked={impSel.has(t.numTransaction)}
                          onChange={() =>
                            setImpSel((p) => {
                              const n = new Set(p);
                              if (n.has(t.numTransaction)) n.delete(t.numTransaction);
                              else n.add(t.numTransaction);
                              return n;
                            })
                          }
                        />
                        <span className="num w-24 shrink-0 text-gray-500">{t.date ? formatDate(t.date) : "—"}</span>
                        <span className="num w-24 shrink-0 font-semibold">{formatCurrency(t.amount, t.currency)}</span>
                        <span className="min-w-0 flex-1 truncate text-gray-600">{t.name ?? t.phone ?? ""}</span>
                        <span className={t.passed ? "text-emerald-600" : "text-rose-600"}>{t.statusText ?? (t.passed ? "עבר" : "לא עבר")}</span>
                        {t.known && <span className="text-xs text-gray-400">קיימת באתר</span>}
                      </label>
                    ))}
                  </div>
                  <div className="mt-2 flex items-center gap-3">
                    <button className="btn-primary !py-1.5 text-sm" disabled={!impSel.size || impBusy} onClick={impAttach}>
                      {impBusy ? "מייבא…" : `ייבא ${impSel.size || ""} נבחרות`}
                    </button>
                    <button type="button" className="text-xs text-brand-600 hover:underline" onClick={() => setImpSel(new Set(impItems.map((t) => t.numTransaction)))}>
                      בחר הכל
                    </button>
                  </div>
                </>
              )}
            </div>
          )}

          {chargeOpen && (
            <div className="mb-3 rounded-xl border border-brand-100 bg-brand-50/40 p-3">
              <div className="mb-2">
                <label className="label">סכום לחיוב</label>
                <div className="flex items-center gap-2">
                  <input
                    className="input max-w-[12rem]"
                    inputMode="decimal"
                    dir="ltr"
                    placeholder="הקלד סכום"
                    value={chargeAmount}
                    onChange={(e) => setChargeAmount(e.target.value.replace(/[^\d.]/g, ""))}
                  />
                  {balanceOrig > 0 && (
                    <button
                      type="button"
                      className="text-xs text-brand-600 hover:underline"
                      onClick={() => setChargeAmount(String(Math.round(balanceOrig * 100) / 100))}
                    >
                      יתרה: {formatCurrency(balanceOrig, oblCurrency)}
                    </button>
                  )}
                </div>
              </div>
              {contactCards.length > 0 && (
                <div className="mb-2 flex gap-2">
                  <button
                    type="button"
                    className={chargeMode === "existing" ? "btn-primary flex-1 !py-1.5 text-xs" : "btn-secondary flex-1 !py-1.5 text-xs"}
                    onClick={() => setChargeMode("existing")}
                  >
                    כרטיס שמור
                  </button>
                  <button
                    type="button"
                    className={chargeMode === "new" ? "btn-primary flex-1 !py-1.5 text-xs" : "btn-secondary flex-1 !py-1.5 text-xs"}
                    onClick={() => setChargeMode("new")}
                  >
                    כרטיס חדש
                  </button>
                </div>
              )}
              <div className="mb-2">
                <ReceiptNameFields value={chargeReceipt} onChange={setChargeReceipt} />
              </div>
              {chargeMode === "existing" && contactCards.length > 0 ? (
                <div className="flex flex-wrap items-center gap-2">
                  <select
                    className="input max-w-[16rem]"
                    value={chargeCardId}
                    onChange={(e) => setChargeCardId(e.target.value ? Number(e.target.value) : "")}
                  >
                    {contactCards.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.brand ?? "כרטיס"} •••• {c.last4 ?? "????"}
                        {c.isDefault ? " (ברירת מחדל)" : ""}
                      </option>
                    ))}
                  </select>
                  <button className="btn-danger !py-1.5 text-xs" onClick={chargeBalance} disabled={chargeBusy}>
                    {chargeBusy ? "מחייב…" : (Number(chargeAmount) > 0 ? `חייב ${formatCurrency(Number(chargeAmount), oblCurrency)}` : "חייב")}
                  </button>
                </div>
              ) : (
                <div className="space-y-2">
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                    <input
                      className="input col-span-2"
                      inputMode="numeric"
                      placeholder="מספר כרטיס"
                      value={chargeCard.cardNumber}
                      onChange={(e) => setChargeCard((c) => ({ ...c, cardNumber: e.target.value }))}
                    />
                    <input
                      className="input"
                      placeholder="תוקף MMYY"
                      maxLength={4}
                      value={chargeCard.cardExpiry}
                      onChange={(e) => setChargeCard((c) => ({ ...c, cardExpiry: e.target.value.replace(/\D/g, "").slice(0, 4) }))}
                    />
                    <input
                      className="input"
                      inputMode="numeric"
                      maxLength={4}
                      placeholder="CVV"
                      value={chargeCard.cvv}
                      onChange={(e) => setChargeCard((c) => ({ ...c, cvv: e.target.value.replace(/\D/g, "").slice(0, 4) }))}
                    />
                    <input
                      className="input col-span-2"
                      placeholder="שם בעל הכרטיס"
                      value={chargeCard.cardHolder}
                      onChange={(e) => setChargeCard((c) => ({ ...c, cardHolder: e.target.value }))}
                    />
                  </div>
                  <label className="flex items-center gap-2 text-xs text-gray-600">
                    <input
                      type="checkbox"
                      className="h-4 w-4 accent-brand-600"
                      checked={chargeCard.saveCard}
                      onChange={(e) => setChargeCard((c) => ({ ...c, saveCard: e.target.checked }))}
                    />
                    שמור כרטיס לאיש הקשר לשימוש הבא
                  </label>
                  <button className="btn-danger !py-1.5 text-xs" onClick={chargeBalance} disabled={chargeBusy}>
                    {chargeBusy ? "מחייב…" : (Number(chargeAmount) > 0 ? `חייב ${formatCurrency(Number(chargeAmount), oblCurrency)}` : "חייב")}
                  </button>
                </div>
              )}
              {chargeError && <p className="mt-2 text-xs text-red-600">{chargeError}</p>}
              <p className="mt-1 text-xs text-gray-400">חיוב בפועל בקשר; העסקה תירשם אוטומטית.</p>
            </div>
          )}
          {transactions.length === 0 ? (
            <p className="py-6 text-center text-sm text-gray-400">אין עסקאות להתחייבות זו</p>
          ) : (
            <div className="overflow-x-auto rounded-lg border border-gray-200">
              <table className="w-full">
                <thead className="border-b border-gray-200 bg-gray-50">
                  <tr>
                    <th className="th">תאריך</th>
                    <th className="th">סכום</th>
                    <th className="th">מקור</th>
                    <th className="th">סטטוס</th>
                    <th className="th">הערה</th>
                    <th className="th"></th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-100">
                  {transactions.map((t) => (
                    <Fragment key={t.id}>
                    <tr className="cursor-pointer hover:bg-gray-50" onClick={() => setOpenTx((v) => (v === t.id ? null : (t.id ?? null)))}>
                      <td className="td">
                        <span className="ml-1 text-gray-400">{openTx === t.id ? "▾" : "▸"}</span>
                        {formatDate(t.transactionDate)}
                      </td>
                      <td className="td font-medium">{formatMoney(t.amount, t.currency, t.amountIls)}</td>
                      <td className="td">{t.source === "api" ? "קשר" : "ידני"}</td>
                      <td className="td">
                        <TxStatusBadge
                          code={(t as { statusCode?: number | null }).statusCode}
                          text={(t as { statusText?: string | null }).statusText}
                        />
                      </td>
                      <td className="td text-gray-500"><TxNote t={t as never} /></td>
                      <td className="td text-left" onClick={(e) => e.stopPropagation()}>
                        {t.source === "api" ? (
                          // Kesher-sourced transactions are read-only (§8.3).
                          (t as { kesherNumTransaction?: string | null }).kesherNumTransaction ||
                          (t.comment ?? "").startsWith("חלק מעסקת קשר") ? (
                            <>
                            {((t.comment ?? "").startsWith("חלק מעסקת קשר") ||
                              (String((obligation as { comment?: string | null }).comment ?? "").startsWith("התקבל מקשר") &&
                                !(obligation as { categoryId?: number | null }).categoryId)) && (
                              <button
                                className="ml-3 text-sm text-brand-600 hover:underline"
                                onClick={() => openReassign(t.id!)}
                              >
                                שנה שיוך
                              </button>
                            )}
                            {!(t.comment ?? "").startsWith("חלק מעסקת קשר") && (
                              <button className="ml-3 text-sm text-brand-600 hover:underline" onClick={() => openSplit(t)}>
                                ✂ חלק
                              </button>
                            )}
                            <ConfirmButton
                              className="text-sm text-red-600 hover:underline"
                              message="לבטל את החיוב בקשר ולמחוק את העסקה?"
                              onConfirm={() => deleteTransaction(t.id!)}
                            >
                              ביטול
                            </ConfirmButton>
                            </>
                          ) : (
                            <span className="whitespace-nowrap text-xs text-gray-400" title="עסקת קשר — לקריאה בלבד">
                              🔒 קשר
                            </span>
                          )
                        ) : (
                          <>
                            <button
                              className="text-sm text-brand-600 hover:underline"
                              onClick={() => setTxEditing(t)}
                            >
                              עריכה
                            </button>
                            {!(t.comment ?? "").startsWith("חלק מעסקת קשר") && (
                              <button className="mr-3 text-sm text-brand-600 hover:underline" onClick={() => openSplit(t)}>
                                ✂ חלק
                              </button>
                            )}
                            <ConfirmButton
                              className="mr-3 text-sm text-red-600 hover:underline"
                              message="למחוק את העסקה?"
                              onConfirm={() => deleteTransaction(t.id!)}
                            >
                              מחיקה
                            </ConfirmButton>
                          </>
                        )}
                      </td>
                    </tr>
                    {openTx === t.id && (
                      <tr className="bg-slate-50">
                        <td colSpan={6} className="px-4 py-3 text-xs text-gray-700">
                          {(() => {
                            const x = t as unknown as Record<string, string | number | null | undefined>;
                            const items: [string, unknown][] = [
                              ["אסמכתא קשר", x.kesherObligationReference],
                              ["מספר עסקה בקשר", x.kesherNumTransaction],
                              ["מספר אישור", x.authNum],
                              ["כרטיס", x.cardLast4 ? `****${x.cardLast4}${x.cardExpiry ? ` (${x.cardExpiry})` : ""}` : null],
                              ["אמצעי", statusLabel(PAYMENT_METHOD, String(x.chargeOptionType ?? ""))],
                              ["שם משלם", x.payerName],
                              ["טלפון משלם", x.payerPhone],
                              ["פרויקט", x.projectName],
                              ["קבלה", x.receiptDocNumber],
                              ["בנק / סניף / חשבון", [x.bank, x.branch, x.account].filter(Boolean).join(" / ") || null],
                              ["צ'ק", x.checkNumber],
                              ["הערה", t.comment],
                            ];
                            return (
                              <div className="grid grid-cols-2 gap-x-6 gap-y-1 sm:grid-cols-3">
                                {items
                                  .filter(([, v]) => v !== null && v !== undefined && v !== "")
                                  .map(([k, v]) => (
                                    <div key={k}>
                                      <span className="text-gray-400">{k}: </span>
                                      <span className="font-medium" dir="auto">{String(v)}</span>
                                    </div>
                                  ))}
                                {x.receiptLink ? (
                                  <a className="text-brand-600 hover:underline" href={String(x.receiptLink)} target="_blank" rel="noreferrer" onClick={(e) => e.stopPropagation()}>
                                    📄 פתח קבלה
                                  </a>
                                ) : null}
                              </div>
                            );
                          })()}
                        </td>
                      </tr>
                    )}
                    </Fragment>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
          )}
          </div>
        </div>
      )}
    </div>
  );
}

function TabBtn({
  active,
  onClick,
  children,
}: {
  active: boolean;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      onClick={onClick}
      className={`rounded-full px-4 py-1.5 text-sm font-semibold transition-colors ${
        active
          ? "bg-brand-700 text-white shadow-sm"
          : "border border-gray-200 bg-white text-gray-600 hover:bg-gray-50"
      }`}
    >
      {children}
    </button>
  );
}

interface Communication {
  id: number;
  date: string;
  note: string;
}

// שיחות — communication log for an obligation (or transaction).
export function CommunicationsSection({
  obligationId,
  transactionId,
}: {
  obligationId?: number;
  transactionId?: number;
}) {
  const [rows, setRows] = useState<Communication[]>([]);
  const [note, setNote] = useState("");
  const [date, setDate] = useState(new Date().toISOString().slice(0, 10));
  const [busy, setBusy] = useState(false);
  const query = obligationId ? `obligationId=${obligationId}` : `transactionId=${transactionId}`;

  const load = useCallback(async () => {
    setRows(await api<Communication[]>(`/api/communications?${query}`));
  }, [query]);

  useEffect(() => {
    load();
  }, [load]);

  async function add(e: React.FormEvent) {
    e.preventDefault();
    if (!note.trim()) return;
    setBusy(true);
    try {
      await api("/api/communications", {
        method: "POST",
        body: { obligationId, transactionId, date, note },
      });
      setNote("");
      setDate(new Date().toISOString().slice(0, 10));
      load();
    } finally {
      setBusy(false);
    }
  }

  async function remove(id: number) {
    await api(`/api/communications/${id}`, { method: "DELETE" });
    load();
  }

  return (
    <div className="space-y-4">
      <form onSubmit={add} className="rounded-xl border border-gray-200 bg-gray-50/50 p-3">
        <div className="mb-2 flex items-center gap-2">
          <label className="text-sm text-gray-500">תאריך</label>
          <input
            type="date"
            className="input max-w-[10rem]"
            value={date}
            onChange={(e) => setDate(e.target.value)}
          />
        </div>
        <textarea
          className="input"
          rows={2}
          placeholder="מה דיברת עם האדם…"
          value={note}
          onChange={(e) => setNote(e.target.value)}
        />
        <div className="mt-2 flex justify-end">
          <button type="submit" className="btn-primary !py-1.5 text-sm" disabled={busy}>
            + הוסף שיחה
          </button>
        </div>
      </form>

      {rows.length === 0 ? (
        <p className="py-4 text-center text-sm text-gray-400">אין עדיין שיחות</p>
      ) : (
        <ul className="space-y-2">
          {rows.map((c) => (
            <li key={c.id} className="rounded-lg border border-gray-200 px-3 py-2">
              <div className="mb-0.5 flex items-center justify-between">
                <span className="text-xs font-medium text-gray-500">{formatDate(c.date)}</span>
                <ConfirmButton
                  className="text-xs text-red-500 hover:underline"
                  message="למחוק שיחה זו?"
                  onConfirm={() => remove(c.id)}
                >
                  מחיקה
                </ConfirmButton>
              </div>
              <p className="whitespace-pre-wrap text-sm text-gray-800">{c.note}</p>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
