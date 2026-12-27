"use client";

import { uiAlert } from "@/components/AppDialog";
import { useEffect, useState } from "react";
import { useSession } from "next-auth/react";
import { api } from "@/lib/client";
import { formatCurrency, currencyIso } from "@/lib/format";
import { OBLIGATION_STATUS, PAYMENT_METHOD, OBLIGATION_KIND, CURRENCY } from "@/lib/constants";
import { ReceiptNameFields, EMPTY_RECEIPT, receiptBody, type ReceiptNameValue } from "@/components/ReceiptNameFields";
import { AmountInput } from "@/components/AmountInput";

interface Category {
  id: number;
  mainCategory: string;
  category: string;
  defaultPrice: number;
  scopes?: string[];
}

export interface SavedCard {
  id: number;
  last4: string | null;
  brand: string | null;
  isDefault: boolean;
}

interface ContactOption {
  id: number;
  firstName: string;
  lastName: string | null;
  phone: string | null;
}

export interface ObligationData {
  id?: number;
  kind?: "income" | "expense";
  categoryId?: number | null;
  contactId?: number | null;
  creditCardId?: number | null;
  chargeType?: "recurring" | "installments" | "onetime";
  recurringAmount?: number;
  currency?: number;
  numPayments?: number;
  chargeDay?: number | null;
  startDate?: string;
  status?: string;
  paymentMethod?: string;
  bank?: string | null;
  branch?: string | null;
  account?: string | null;
  checkNumber?: string | null;
  projectNumber?: string | null;
  comment?: string | null;
  handled?: boolean;
  kesherObligationReference?: string | null;
}

const BRANDS = ["ויזה", "מאסטרקארד", "ישראכרט", "אמריקן אקספרס", "דיינרס"];

// Emoji per payment method, for the selectable payment cards.
const PAYMENT_ICON: Record<string, string> = {
  credit: "💳",
  cash: "💵",
  bank: "🏦",
  check: "🧾",
  bit: "📱",
};

export function ObligationForm({
  obligation,
  fixedContactId,
  fixedKind,
  categoryScope,
  contactCards = [],
  onSaved,
  onCancel,
}: {
  obligation?: ObligationData;
  fixedContactId?: number | null;
  fixedKind?: "income" | "expense";
  categoryScope?: string; // when set, only categories with this scope are shown
  contactCards?: SavedCard[];
  onSaved: () => void;
  onCancel: () => void;
}) {
  const isEdit = Boolean(obligation?.id);
  const [categories, setCategories] = useState<Category[]>([]);
  const [form, setForm] = useState<ObligationData>(
    obligation ?? {
      kind: fixedKind ?? "income",
      contactId: fixedContactId ?? null,
      chargeType: "recurring",
      recurringAmount: 0,
      currency: 1,
      numPayments: 9999,
      startDate: new Date().toISOString().slice(0, 10),
      status: "active",
      paymentMethod: "cash",
    },
  );

  // Credit-card selection (only relevant for NEW credit obligations).
  const [receipt, setReceipt] = useState<ReceiptNameValue>(EMPTY_RECEIPT);
  const [cardMode, setCardMode] = useState<"existing" | "new">(
    contactCards.length > 0 ? "existing" : "new",
  );
  const [selectedCardId, setSelectedCardId] = useState<number | "">(
    contactCards.find((c) => c.isDefault)?.id ?? contactCards[0]?.id ?? "",
  );
  const [card, setCard] = useState({
    cardNumber: "",
    cardExpiry: "",
    cvv: "",
    cardHolder: "",
    cardBrand: "",
    saveCard: true,
  });
  // Converting an existing (non-Kesher) obligation to credit → charge the card now?
  const [chargeNow, setChargeNow] = useState(true);
  // "שייך לאיש קשר" — link a standalone obligation to a customer. Searchable picker.
  const [contacts, setContacts] = useState<ContactOption[]>([]);
  const [contactQuery, setContactQuery] = useState("");
  const [contactOpen, setContactOpen] = useState(false);
  // Two-step category picker: pick קטגוריה ראשית, then the קטגוריה under it.
  const [mainCat, setMainCat] = useState("");

  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  // When editing a Kesher-tracked hok, ask whether to also push the change to Kesher.
  const [askKesher, setAskKesher] = useState(false);
  // Non-credit obligations: optionally record the received payment (transaction)
  // on the same form. (Credit goes through Kesher, which reports transactions.)
  const [recordTx, setRecordTx] = useState(false);
  const [txAmount, setTxAmount] = useState("");
  const [txDate, setTxDate] = useState(new Date().toISOString().slice(0, 10));

  // Exchange rates (ISO code -> ₪ per 1 unit) for the live conversion preview.
  const [rates, setRates] = useState<Record<string, number>>({});
  // Kesher projects (פרויקטים) for the project picker.
  const [projects, setProjects] = useState<{ projectNumber: string; name: string }[]>([]);

  useEffect(() => {
    api<Category[]>("/api/categories").then(setCategories).catch(() => {});
    api<{ code: string; rateToIls: number }[]>("/api/currency-rates")
      .then((rows) => {
        const m: Record<string, number> = {};
        for (const r of rows) m[r.code] = Number(r.rateToIls);
        setRates(m);
      })
      .catch(() => {});
    api<{ projectNumber: string; name: string }[]>("/api/kesher/projects")
      .then(setProjects)
      .catch(() => {});
  }, []);

  // Linking a standalone income record to a contact: add it as a NEW obligation, or take it off an existing debt.
  const [payMode, setPayMode] = useState<"new" | "debt">("new");
  const [debts, setDebts] = useState<{ id: number; label: string; balance: number }[]>([]);
  const [targetDebt, setTargetDebt] = useState<number | "">("");
  // Contacts for the "שייך לאיש קשר" picker — only when not already tied to a contact.
  const showContactSelect = fixedContactId == null;
  useEffect(() => {
    if (!showContactSelect) return;
    api<ContactOption[]>("/api/contacts").then(setContacts).catch(() => {});
  }, [showContactSelect]);

  const canApplyToDebt = isEdit && !obligation?.contactId && fixedContactId == null &&
    (!obligation?.kesherObligationReference || String(obligation?.status) === "finished");
  useEffect(() => {
    if (!canApplyToDebt || !form.contactId) {
      setDebts([]);
      setPayMode("new");
      return;
    }
    api<{ id: number; label: string; balance: number }[]>(
      `/api/obligations/${obligation!.id}/apply-to-debts?contactId=${form.contactId}`,
    )
      .then(setDebts)
      .catch(() => setDebts([]));
  }, [canApplyToDebt, form.contactId, obligation]);

  // When editing, preselect the main category from the already-chosen category.
  useEffect(() => {
    if (!mainCat && form.categoryId) {
      const cat = categories.find((c) => c.id === form.categoryId);
      if (cat) setMainCat(cat.mainCategory);
    }
  }, [categories, form.categoryId, mainCat]);

  // Live currency conversion for the selected foreign currency.
  const currencyNum = Number(form.currency ?? 1);
  const rate = currencyNum !== 1 ? rates[currencyIso(currencyNum)] : undefined;
  const curSymbol =
    ({ 1: "₪", 2: "$", 826: "£", 978: "€", 124: "C$" } as Record<number, string>)[currencyNum] ?? "₪";

  function set<K extends keyof ObligationData>(k: K, v: ObligationData[K]) {
    setForm((f) => ({ ...f, [k]: v }));
  }
  function setC(k: keyof typeof card, v: unknown) {
    setCard((c) => ({ ...c, [k]: v }));
  }

  const contactName = (c: ContactOption) => `${c.firstName} ${c.lastName ?? ""}`.trim();
  const selectedContact = contacts.find((c) => c.id === form.contactId) ?? null;
  const contactMatches = (() => {
    const q = contactQuery.trim().toLowerCase();
    if (!q) return contacts.slice(0, 30);
    const words = q.split(/\s+/).filter(Boolean);
    return contacts
      .filter((c) => {
        const hay = `${contactName(c)} ${c.phone ?? ""}`.toLowerCase();
        return words.every((w) => hay.includes(w));
      })
      .slice(0, 30);
  })();

  // Category (two-step): some main categories have real sub-categories, some don't.
  // A main with >1 entry under it opens the second (קטגוריה) dropdown; a main with a
  // single entry IS the category — selecting it sets it directly, no second dropdown.
  const catInScope = (c: Category) => !categoryScope || (c.scopes?.includes(categoryScope) ?? true);
  const subsOfMain = mainCat ? categories.filter((c) => c.mainCategory === mainCat && catInScope(c)) : [];
  const showSubDropdown = subsOfMain.length > 1;

  const isCredit = form.paymentMethod === "credit";
  const chargesViaKesher = !isEdit && isCredit; // new credit obligation → charge/set up in Kesher
  const isRecurringCredit = chargesViaKesher && form.chargeType === "recurring";
  // Start date after today → Kesher holds the charge for that date (no charge now).
  const startsInFuture = (() => {
    if (!form.startDate) return false;
    const t = new Date();
    t.setHours(0, 0, 0, 0);
    const s = new Date(form.startDate);
    return !Number.isNaN(s.getTime()) && s.getTime() > t.getTime();
  })();
  // A hok Kesher owns (imported or created via Kesher). Kesher's UpdateObligation
  // can change only Sum / Day / StartDate / NumPayments / status — NOT the charge
  // type or payment method. So lock those two when editing such an obligation.
  const isKesherTracked = isEdit && Boolean(obligation?.kesherObligationReference);
  // A hok Kesher considers closed can't be modified in Kesher at all — any change
  // that syncs (amount/day/date/payments/status) will be rejected.
  const wantsExtend =
    isEdit &&
    isKesherTracked &&
    obligation?.paymentMethod === "credit" &&
    obligation?.chargeType === "recurring" &&
    Number(obligation?.numPayments) !== 9999 &&
    Number(form.numPayments) === 9999;
  const CLOSED_STATUSES = ["finished", "cancelled", "bank_auth_cancelled", "payment_method_cancelled"];
  const isClosedInKesher = isKesherTracked && CLOSED_STATUSES.includes(String(form.status));
  // Editing a non-Kesher obligation that is (now) credit — e.g. was מזומן, switched
  // to כרטיס אשראי. Offer a card and charge the balance on save (one-time, via Kesher).
  const editCreditCharge = isEdit && isCredit && !isKesherTracked;
  // Kesher field-lock (brief §8): סכום/תשלומים/תאריך/מטבע are "admin-only, local-only"
  // on a Kesher-owned hok — disabled for regular users, editable (locally) for an admin.
  const { data: session } = useSession();
  const isAdmin = session?.user?.role === "admin";
  const C_LABEL: Record<string, string> = { recurringAmount: "סכום", numPayments: "תשלומים", startDate: "תאריך", currency: "מטבע" };
  const lockC = (field: keyof typeof C_LABEL): { disabled: boolean; note: string | null } =>
    !isKesherTracked
      ? { disabled: false, note: null }
      : { disabled: !isAdmin, note: `קשר לא מאפשר לשנות ${C_LABEL[field]} — ישתנה במערכת בלבד${isAdmin ? "" : " (מנהל בלבד)"}.` };
  // Non-credit payments (מזומן/צ׳ק/העברה/ביט) are always one-time: no charge-type
  // toggle, no installments, no monthly charge day.
  const isOnetime = form.chargeType === "onetime" || !isCredit;
  const amount = Number(form.recurringAmount ?? 0);
  const n = Number(form.numPayments ?? 0);
  const chargeHint =
    isOnetime
      ? `חיוב חד פעמי של ${formatCurrency(amount)}`
      : form.chargeType === "installments" && n > 1
        ? `${formatCurrency(amount / n)} × ${n} תשלומים`
        : form.chargeType === "recurring"
          ? n === 9999
            ? `${formatCurrency(amount)} בכל חודש (ללא הגבלה)`
            : `${formatCurrency(amount)} × ${n} חודשים = ${formatCurrency(amount * n)}`
          : "";

  // Switching charge type: one-time is always a single payment.
  function setChargeType(t: "recurring" | "installments" | "onetime") {
    setForm((f) => ({ ...f, chargeType: t, numPayments: t === "onetime" ? 1 : f.numPayments }));
  }

  function submit(e: React.FormEvent) {
    e.preventDefault();
    // Editing a Kesher-tracked hok → ask first whether to also update Kesher.
    if (isKesherTracked && canApplyToDebt && payMode === "debt") {
      doSave(true); // closed in Kesher: local-only change, then the payment goes onto the debt
      return;
    }
    if (isKesherTracked && !wantsExtend) {
      setAskKesher(true);
      return;
    }
    doSave(false);
  }

  async function doSave(localOnly: boolean) {
    setAskKesher(false);
    setError(null);
    setSaving(true);
    try {
      const base = {
        ...form,
        contactId: fixedContactId ?? form.contactId ?? null,
        kind: fixedKind ?? form.kind,
        // Non-credit obligations are always a single one-time entry.
        ...(!isCredit ? { chargeType: "onetime" as const, numPayments: 1, chargeDay: null } : {}),
      };

      if (isEdit) {
        // Choosing "ללא הגבלה" on a finite Kesher credit hok = extend it: Kesher won't
        // edit a closed hok, so open a new unlimited one from the next charge day.
        if (wantsExtend && !localOnly) {
          const ext = await api<{ oldStopped?: boolean }>(`/api/obligations/${obligation!.id}/extend`, { method: "POST" });
          uiAlert(
            "נוצרה בקשר הוראה חדשה ללא הגבלה, שמתחילה מהחיוב הבא." +
              (ext.oldStopped
                ? " ההוראה הישנה בוטלה בקשר ונשארת כהיסטוריה."
                : " שים לב: ההוראה הישנה לא נעצרה בקשר (או שכבר הייתה סגורה). בדוק בקשר שהיא מבוטלת, כדי למנוע חיוב כפול."),
          );
          onSaved();
          return;
        }
        await api(`/api/obligations/${obligation!.id}`, { method: "PATCH", body: { ...base, localOnly } });
        if (canApplyToDebt && payMode === "debt" && base.contactId) {
          const r = await api<{ applied: number }>(`/api/obligations/${obligation!.id}/apply-to-debts`, {
            method: "POST",
            body: { contactId: base.contactId, targetObligationId: targetDebt || undefined },
          });
          uiAlert(`ירדו מחובות איש הקשר ${r.applied.toLocaleString("he-IL")} ₪`);
          onSaved();
          return;
        }
        // Converted to credit (non-Kesher) and asked to charge now → charge the balance.
        if (editCreditCharge && chargeNow) {
          if (cardMode === "existing" && !selectedCardId && contactCards.length > 0) {
            throw new Error("יש לבחור כרטיס לחיוב");
          }
          if ((cardMode === "new" || contactCards.length === 0) && !card.cardNumber.trim()) {
            throw new Error("יש להזין מספר כרטיס לחיוב");
          }
          await api(`/api/obligations/${obligation!.id}/charge-balance`, {
            method: "POST",
            body: {
              ...receiptBody(receipt),
              ...(cardMode === "existing" && selectedCardId
                ? { cardId: selectedCardId }
                : {
                    cardNumber: card.cardNumber,
                    cardExpiry: card.cardExpiry,
                    cvv: card.cvv,
                    cardHolder: card.cardHolder,
                    cardBrand: card.cardBrand,
                    saveCard: card.saveCard,
                  }),
            },
          });
        }
      } else if (isCredit) {
        // Path A — create the obligation AND set it up in Kesher. For הוראת קבע
        // (CreditType 10) Kesher creates the recurring hok and charges it monthly;
        // one-time / installments charge immediately. All use a saved/new card.
        if (cardMode === "existing" && !selectedCardId) {
          throw new Error("יש לבחור כרטיס לחיוב");
        }
        await api("/api/obligations/create-and-charge", {
          method: "POST",
          body: {
            ...base,
            ...receiptBody(receipt),
            useCardId: cardMode === "existing" ? selectedCardId : null,
            ...(cardMode === "new"
              ? {
                  cardNumber: card.cardNumber,
                  cardExpiry: card.cardExpiry,
                  cvv: card.cvv,
                  cardHolder: card.cardHolder,
                  cardBrand: card.cardBrand,
                  saveCard: card.saveCard,
                }
              : {}),
          },
        });
      } else {
        // Non-credit: create the obligation, and optionally record the received
        // payment as a transaction on the same form.
        const created = await api<{ id: number }>("/api/obligations", { method: "POST", body: base });
        if (recordTx) {
          await api("/api/transactions", {
            method: "POST",
            body: {
              obligationId: created.id,
              contactId: base.contactId,
              source: "manual",
              amount: Number(txAmount) || Number(form.recurringAmount) || 0,
              currency: Number(form.currency ?? 1), // the payment is in the obligation's currency
              transactionDate: txDate || form.startDate,
              transactionType: "debit",
              chargeOptionType: form.paymentMethod,
              statusCode: 4, // עבר בהצלחה (received)
              statusText: "התקבל",
              bank: form.bank ?? null,
              branch: form.branch ?? null,
              account: form.account ?? null,
              comment: form.checkNumber ? `צ׳ק ${form.checkNumber}` : form.comment ?? null,
              kind: base.kind,
            },
          });
        }
      }
      onSaved();
    } catch (err) {
      setError(err instanceof Error ? err.message : "שגיאה");
    } finally {
      setSaving(false);
    }
  }

  return (
    <form onSubmit={submit} className="k-form space-y-5">
      {isClosedInKesher && (
        <div className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-sm text-amber-800">
          ⚠️ הוראה זו סגורה בקשר ({OBLIGATION_STATUS[form.status as keyof typeof OBLIGATION_STATUS] ?? form.status}).
          קשר לא מאפשר לשנות סכום, תשלומים, תאריך או סטטוס בהוראה שהסתיימה/בוטלה, ולכן שינויים כאלה יידחו ולא יישמרו.
          לחיוב נוסף יש ליצור התחייבות חדשה. (ניתן לערוך הערה בלבד.)
        </div>
      )}
      <div className="grid grid-cols-1 gap-x-4 gap-y-5 sm:grid-cols-2">
        {!fixedKind && (
          <div>
            <label className="label">סוג</label>
            <select
              className="input"
              value={form.kind}
              onChange={(e) => set("kind", e.target.value as "income" | "expense")}
            >
              {Object.entries(OBLIGATION_KIND).map(([v, l]) => (
                <option key={v} value={v}>
                  {l}
                </option>
              ))}
            </select>
          </div>
        )}
        <div>
          <label className="label">קטגוריה ראשית</label>
          <select
            className="input"
            value={mainCat}
            onChange={(e) => {
              const m = e.target.value;
              setMainCat(m);
              // If this main has a single entry, select it directly (no sub dropdown).
              const subs = categories.filter((c) => c.mainCategory === m && catInScope(c));
              if (subs.length === 1) {
                set("categoryId", subs[0].id);
                if (!form.recurringAmount) set("recurringAmount", Number(subs[0].defaultPrice));
              } else {
                set("categoryId", null);
              }
            }}
          >
            <option value="">— בחר —</option>
            {[
              ...new Set(
                categories
                  .filter((c) => !categoryScope || (c.scopes?.includes(categoryScope) ?? true))
                  .map((c) => c.mainCategory),
              ),
            ]
              .sort((a, b) => a.localeCompare(b, "he", { numeric: true }))
              .map((m) => (
                <option key={m} value={m}>
                  {m}
                </option>
              ))}
          </select>
        </div>
        {showSubDropdown && (
          <div>
            <label className="label">קטגוריה</label>
            <select
              className="input"
              value={form.categoryId ?? ""}
              onChange={(e) => {
                const cid = e.target.value ? Number(e.target.value) : null;
                set("categoryId", cid);
                const cat = categories.find((c) => c.id === cid);
                if (cat && !form.recurringAmount) set("recurringAmount", Number(cat.defaultPrice));
              }}
            >
              <option value="">— בחר —</option>
              {subsOfMain
                // Sort descending (z→a / 400→240).
                .sort((a, b) => b.category.localeCompare(a.category, "he", { numeric: true }))
                .map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.category}
                  </option>
                ))}
            </select>
          </div>
        )}

        {showContactSelect && (
          <div>
            <label className="label">שייך לאיש קשר</label>
            {selectedContact ? (
              <div className="input flex items-center justify-between">
                <span className="truncate">
                  {contactName(selectedContact)}
                  {selectedContact.phone ? <span className="mr-2 text-xs text-gray-400">{selectedContact.phone}</span> : null}
                </span>
                <button
                  type="button"
                  className="shrink-0 text-gray-400 hover:text-gray-600"
                  onClick={() => {
                    set("contactId", null);
                    setContactQuery("");
                  }}
                  aria-label="הסר שיוך"
                >
                  ✕
                </button>
              </div>
            ) : (
              <div className="relative">
                <input
                  className="input"
                  placeholder="חיפוש איש קשר לפי שם או טלפון…"
                  value={contactQuery}
                  onChange={(e) => {
                    setContactQuery(e.target.value);
                    setContactOpen(true);
                  }}
                  onFocus={() => setContactOpen(true)}
                  onBlur={() => setTimeout(() => setContactOpen(false), 150)}
                />
                {contactOpen && contactMatches.length > 0 && (
                  <ul className="absolute z-20 mt-1 max-h-56 w-full overflow-auto rounded-lg border border-gray-200 bg-white shadow-lg">
                    {contactMatches.map((c) => (
                      <li key={c.id}>
                        <button
                          type="button"
                          className="flex w-full items-center justify-between px-3 py-2 text-right text-sm hover:bg-brand-50"
                          onMouseDown={(e) => e.preventDefault()}
                          onClick={() => {
                            set("contactId", c.id);
                            setContactOpen(false);
                          }}
                        >
                          <span className="truncate">{contactName(c)}</span>
                          {c.phone && <span className="shrink-0 text-xs text-gray-400">{c.phone}</span>}
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            )}
          </div>
        )}

        {canApplyToDebt && form.contactId && debts.length > 0 && (
          <div className="sm:col-span-2 rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm">
            <div className="mb-2 font-semibold">לאיש הקשר יש חובות פתוחים. מה לעשות עם ההכנסה הזו?</div>
            <label className="mb-1 flex items-center gap-2">
              <input type="radio" checked={payMode === "new"} onChange={() => setPayMode("new")} />
              להוסיף אותה לאיש הקשר כהתחייבות חדשה
            </label>
            <label className="flex items-center gap-2">
              <input type="radio" checked={payMode === "debt"} onChange={() => setPayMode("debt")} />
              להוריד אותה מחוב קיים של איש הקשר
            </label>
            {payMode === "debt" && (
              <select className="input mt-2" value={targetDebt} onChange={(e) => setTargetDebt(e.target.value ? Number(e.target.value) : "")}>
                <option value="">— החוב הוותיק ביותר קודם —</option>
                {debts.map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.label} · נשאר {d.balance.toLocaleString("he-IL")} ₪
                  </option>
                ))}
              </select>
            )}
          </div>
        )}

        {isCredit && projects.length > 0 && (
          <div className="sm:col-span-2">
            <label className="label">פרויקט בקשר</label>
            <select
              className="input"
              value={form.projectNumber ?? ""}
              onChange={(e) => set("projectNumber", e.target.value || null)}
            >
              <option value="">— פרויקט ברירת מחדל —</option>
              {projects.map((p) => (
                <option key={p.projectNumber} value={p.projectNumber}>
                  {p.name} ({p.projectNumber})
                </option>
              ))}
            </select>
            <p className="mt-1 text-xs text-gray-400">
              הפרויקט בקשר שאליו ישויך החיוב. ריק = פרויקט ברירת המחדל.
            </p>
          </div>
        )}

        <div className="sm:col-span-2">
          <label className="label">אמצעי תשלום</label>
          {isKesherTracked ? (
            // Kesher owns the hok — the payment method is fixed at creation.
            <div className="input flex items-center justify-between bg-gray-50 text-gray-600">
              <span>{PAYMENT_METHOD[form.paymentMethod as keyof typeof PAYMENT_METHOD] ?? form.paymentMethod}</span>
              <span className="text-xs text-gray-400">נקבע בקשר — לא ניתן לשינוי</span>
            </div>
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 sm:grid-cols-4">
              {Object.entries(PAYMENT_METHOD).filter(([v]) => v !== "bit").map(([v, l]) => {
                const active = form.paymentMethod === v;
                return (
                  <button
                    key={v}
                    type="button"
                    onClick={() => set("paymentMethod", v)}
                    className={`flex flex-col items-center gap-1.5 rounded-2xl border-2 px-2 py-3 text-xs font-semibold transition-all ${
                      active
                        ? "border-brand-600 bg-brand-600 text-white shadow-md"
                        : "border-gray-200 bg-white text-gray-600 hover:border-brand-300 hover:bg-brand-50/50"
                    }`}
                  >
                    <span className="text-2xl leading-none">{PAYMENT_ICON[v] ?? "💳"}</span>
                    {l}
                  </button>
                );
              })}
            </div>
          )}
        </div>

        {/* Check payment: check number + bank/branch/account. */}
        {form.paymentMethod === "check" && (
          <div className="sm:col-span-2 grid grid-cols-1 sm:grid-cols-2 gap-3 rounded-xl border border-gray-200 bg-gray-50/50 p-3">
            <div>
              <label className="label">מספר צ׳ק</label>
              <input className="input" value={form.checkNumber ?? ""} onChange={(e) => set("checkNumber", e.target.value)} />
            </div>
            <div>
              <label className="label">בנק</label>
              <input className="input" value={form.bank ?? ""} onChange={(e) => set("bank", e.target.value)} />
            </div>
            <div>
              <label className="label">סניף</label>
              <input className="input" value={form.branch ?? ""} onChange={(e) => set("branch", e.target.value)} />
            </div>
            <div>
              <label className="label">מספר חשבון</label>
              <input className="input" value={form.account ?? ""} onChange={(e) => set("account", e.target.value)} />
            </div>
          </div>
        )}

        {/* Bank transfer / הו״ק: bank/branch/account only. */}
        {form.paymentMethod === "bank" && (
          <div className="sm:col-span-2 grid grid-cols-1 sm:grid-cols-3 gap-3 rounded-xl border border-gray-200 bg-gray-50/50 p-3">
            <div>
              <label className="label">בנק</label>
              <input className="input" value={form.bank ?? ""} onChange={(e) => set("bank", e.target.value)} />
            </div>
            <div>
              <label className="label">סניף</label>
              <input className="input" value={form.branch ?? ""} onChange={(e) => set("branch", e.target.value)} />
            </div>
            <div>
              <label className="label">מספר חשבון</label>
              <input className="input" value={form.account ?? ""} onChange={(e) => set("account", e.target.value)} />
            </div>
          </div>
        )}

        {/* Charge type toggle — credit only, and only when NOT a Kesher-owned hok
            (Kesher can't convert a הוראת קבע to תשלומים etc.). Non-credit = one-time. */}
        {isCredit && !isKesherTracked && (
          <div className="sm:col-span-2">
            <label className="label">סוג חיוב</label>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
              <button
                type="button"
                className={form.chargeType === "recurring" ? "btn-primary" : "btn-secondary"}
                onClick={() => setChargeType("recurring")}
              >
                הוראת קבע
              </button>
              <button
                type="button"
                className={form.chargeType === "installments" ? "btn-primary" : "btn-secondary"}
                onClick={() => setChargeType("installments")}
              >
                תשלומים
              </button>
              <button
                type="button"
                className={form.chargeType === "onetime" ? "btn-primary" : "btn-secondary"}
                onClick={() => setChargeType("onetime")}
              >
                חד פעמי
              </button>
            </div>
            <p className="mt-1 text-xs text-gray-400">
              {form.chargeType === "recurring"
                ? "סכום שנגבה בכל חודש"
                : form.chargeType === "installments"
                  ? "סכום כולל שמחולק למספר תשלומים"
                  : "חיוב יחיד, ללא חזרה"}
            </p>
          </div>
        )}

        {/* Kesher owns this hok — charge type is fixed at creation, read-only. */}
        {isCredit && isKesherTracked && (
          <div className="sm:col-span-2">
            <label className="label">סוג חיוב</label>
            <div className="input flex items-center justify-between bg-gray-50 text-gray-600">
              <span>
                {form.chargeType === "recurring"
                  ? "הוראת קבע"
                  : form.chargeType === "installments"
                    ? "תשלומים"
                    : "חד פעמי"}
              </span>
              <span className="text-xs text-gray-400">נקבע בקשר — לא ניתן לשינוי</span>
            </div>
          </div>
        )}

        <div>
          <label className="label">
            {isOnetime
              ? `סכום (${curSymbol})`
              : form.chargeType === "installments"
                ? `סכום כולל (${curSymbol})`
                : `סכום לחיוב חודשי (${curSymbol})`}
          </label>
          <div className="relative">
            <span className="pointer-events-none absolute inset-y-0 left-3 flex items-center text-base font-bold text-slate-400">
              {curSymbol}
            </span>
            <AmountInput
              className="input !pl-8 text-base font-semibold disabled:bg-gray-50 disabled:text-gray-500"
              value={form.recurringAmount ?? 0}
              placeholder="הקלד סכום"
              disabled={lockC("recurringAmount").disabled}
              onChange={(n) => set("recurringAmount", n)}
            />
          </div>
          {lockC("recurringAmount").note && (
            <p className="mt-1 text-xs text-amber-600">⚠ {lockC("recurringAmount").note}</p>
          )}
          {/* Shekel estimate next to a foreign-currency amount. */}
          {currencyNum !== 1 && amount > 0 && (
            <p className="mt-1 text-xs">
              {rate ? (
                <span className="text-slate-500">
                  ≈ <b className="text-brand-600">{formatCurrency(amount * rate, 1)}</b>{" "}
                  <span className="text-slate-400">(משוער, בשער היום)</span>
                </span>
              ) : (
                <span className="text-amber-600">אין שער חליפין זמין למטבע זה</span>
              )}
            </p>
          )}
        </div>
        <div>
          <label className="label">מטבע</label>
          <select
            className="input disabled:bg-gray-50 disabled:text-gray-500"
            value={form.currency ?? 1}
            disabled={lockC("currency").disabled}
            onChange={(e) => set("currency", Number(e.target.value))}
          >
            {Object.entries(CURRENCY).map(([v, l]) => (
              <option key={v} value={v}>
                {l}
              </option>
            ))}
          </select>
          {lockC("currency").note && (
            <p className="mt-1 text-xs text-amber-600">⚠ {lockC("currency").note}</p>
          )}
          {currencyNum !== 1 && rate && (
            <p className="mt-1 text-xs text-gray-500">
              שער: <b>{rate.toFixed(4)}</b> ₪ ל-1 {curSymbol}
            </p>
          )}
        </div>
        {!isOnetime && (
          <div>
            <label className="label">מספר תשלומים</label>
            <select
              className="input disabled:bg-gray-50 disabled:text-gray-500"
              value={form.numPayments ?? 9999}
              disabled={lockC("numPayments").disabled}
              onChange={(e) => set("numPayments", Number(e.target.value))}
            >
              <option value={9999}>ללא הגבלה</option>
              {Array.from({ length: 25 }, (_, i) => i + 1).map((num) => (
                <option key={num} value={num}>
                  {num}
                </option>
              ))}
              {/* keep an out-of-range existing value selectable (e.g. imported hok) */}
              {form.numPayments != null &&
                form.numPayments !== 9999 &&
                (form.numPayments < 1 || form.numPayments > 25) && (
                  <option value={form.numPayments}>{form.numPayments}</option>
                )}
            </select>
            {wantsExtend ? (
              <p className="mt-1 text-xs text-emerald-700">
                ♾ בשמירה ייפתח בקשר מופע חדש של ההוראה ללא הגבלה (אותו כרטיס, סכום ויום חיוב), שמתחיל מהחיוב הבא.
              </p>
            ) : (
              lockC("numPayments").note && (
                <p className="mt-1 text-xs text-amber-600">⚠ {lockC("numPayments").note}</p>
              )
            )}
          </div>
        )}
        {chargeHint && (
          <div className="sm:col-span-2 -mt-1">
            <p className="rounded-lg bg-gray-50 px-3 py-1.5 text-xs text-gray-500">{chargeHint}</p>
          </div>
        )}

        {!isOnetime && (
          <div>
            <label className="label">יום חיוב בחודש</label>
            <input
              type="number"
              min={1}
              max={31}
              className="input"
              value={form.chargeDay ?? ""}
              onChange={(e) => set("chargeDay", e.target.value ? Number(e.target.value) : null)}
            />
          </div>
        )}
        <div>
          <label className="label">{isOnetime ? "תאריך החיוב" : "תאריך התחלה"}</label>
          <input
            type="date"
            className="input disabled:bg-gray-50 disabled:text-gray-500"
            value={form.startDate?.slice(0, 10) ?? ""}
            disabled={lockC("startDate").disabled}
            onChange={(e) => set("startDate", e.target.value)}
            required
          />
          {lockC("startDate").note && (
            <p className="mt-1 text-xs text-amber-600">⚠ {lockC("startDate").note}</p>
          )}
        </div>
        {/* Change the card on a Kesher-owned hok → syncs via ChangeChargeOption. */}
        {isKesherTracked && isCredit && (
          <div className="sm:col-span-2">
            <label className="label">כרטיס אשראי</label>
            {contactCards.length > 0 ? (
              <select
                className="input"
                value={form.creditCardId ?? ""}
                onChange={(e) => set("creditCardId", e.target.value ? Number(e.target.value) : null)}
              >
                {contactCards.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.brand ?? "כרטיס"} •••• {c.last4 ?? "????"}
                    {c.isDefault ? " (ברירת מחדל)" : ""}
                  </option>
                ))}
              </select>
            ) : (
              <p className="rounded-lg bg-gray-50 px-3 py-2 text-xs text-gray-500">
                אין כרטיסים שמורים לאיש קשר זה. הוסף כרטיס דרך "💳 כרטיסי אשראי" ואז בחר אותו כאן.
              </p>
            )}
            <p className="mt-1 text-xs text-gray-400">
              בחירת כרטיס אחר תעדכן את אמצעי התשלום של הוראת הקבע בקשר.
            </p>
          </div>
        )}
        {/* Status is set from Kesher's results — only expose it when EDITING. */}
        {isEdit && (
          <div>
            <label className="label">סטטוס</label>
            <select className="input" value={form.status} onChange={(e) => set("status", e.target.value)}>
              {Object.entries(OBLIGATION_STATUS).map(([v, l]) => (
                <option key={v} value={v}>
                  {l}
                </option>
              ))}
            </select>
          </div>
        )}
      </div>

      {/* הוראת קבע (Path A): Kesher owns the hok and charges it every month. */}
      {isRecurringCredit && (
        <div className="rounded-xl border border-brand-100 bg-brand-50/40 p-4 text-sm text-gray-600">
          🔁 עם השמירה תיווצר הוראת קבע בקשר עם הכרטיס שנבחר. מרגע זה <b>קשר אחראית</b> על ההוראה
          ותחייב את הכרטיס אוטומטית בכל חודש. כל תשלום (הצלחה או סירוב) ייקלט כאן אוטומטית דרך ה-Webhook.
        </div>
      )}

      {/* Credit-card selection — for new credit obligations AND for an existing
          obligation switched to credit (charge the balance now). */}
      {(chargesViaKesher || editCreditCharge) && (
        <div className="rounded-xl border border-brand-100 bg-brand-50/40 p-4">
          <div className="mb-2 text-sm font-semibold text-gray-700">כרטיס לחיוב</div>

          {editCreditCharge && (
            <div className="mb-3">
              <label className="flex items-center gap-2 text-sm text-gray-700">
                <input type="checkbox" checked={chargeNow} onChange={(e) => setChargeNow(e.target.checked)} />
                חייב את הכרטיס עכשיו בסכום היתרה
              </label>
              <p className="mt-1 text-xs text-gray-400">
                חיוב חד-פעמי בקשר; ההתחייבות תעודכן לאמצעי "כרטיס אשראי". (להקמת הוראת קבע קבועה — צור התחייבות אשראי חדשה.)
              </p>
            </div>
          )}

          {editCreditCharge && !chargeNow ? null : (
          <>
          {contactCards.length > 0 && (
            <div className="mb-3 flex gap-2">
              <button
                type="button"
                className={cardMode === "existing" ? "btn-primary flex-1 !py-1.5 text-xs" : "btn-secondary flex-1 !py-1.5 text-xs"}
                onClick={() => setCardMode("existing")}
              >
                כרטיס שמור
              </button>
              <button
                type="button"
                className={cardMode === "new" ? "btn-primary flex-1 !py-1.5 text-xs" : "btn-secondary flex-1 !py-1.5 text-xs"}
                onClick={() => setCardMode("new")}
              >
                כרטיס חדש
              </button>
            </div>
          )}

          {cardMode === "existing" && contactCards.length > 0 ? (
            <select
              className="input"
              value={selectedCardId}
              onChange={(e) => setSelectedCardId(e.target.value ? Number(e.target.value) : "")}
            >
              {contactCards.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.brand ?? "כרטיס"} •••• {c.last4 ?? "????"}
                  {c.isDefault ? " (ברירת מחדל)" : ""}
                </option>
              ))}
            </select>
          ) : (
            <div className="space-y-3">
              <p className="rounded-lg bg-blue-50 px-3 py-2 text-xs text-blue-700">
                הכרטיס נשלח לקשר לצורך חיוב ויצירת טוקן. מספר הכרטיס וה-CVV אינם נשמרים במערכת.
              </p>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="col-span-2">
                  <label className="label">מספר כרטיס</label>
                  <input
                    className="input"
                    inputMode="numeric"
                    value={card.cardNumber}
                    onChange={(e) => setC("cardNumber", e.target.value)}
                    required={chargesViaKesher || chargeNow}
                  />
                </div>
                <div>
                  <label className="label">תוקף (MMYY)</label>
                  <input
                    className="input"
                    placeholder="1228"
                    maxLength={4}
                    value={card.cardExpiry}
                    onChange={(e) => setC("cardExpiry", e.target.value.replace(/\D/g, "").slice(0, 4))}
                    required={chargesViaKesher || chargeNow}
                  />
                </div>
                <div>
                  <label className="label">CVV</label>
                  <input
                    className="input"
                    inputMode="numeric"
                    maxLength={4}
                    value={card.cvv}
                    onChange={(e) => setC("cvv", e.target.value.replace(/\D/g, "").slice(0, 4))}
                  />
                </div>
                <div>
                  <label className="label">שם בעל הכרטיס</label>
                  <input className="input" value={card.cardHolder} onChange={(e) => setC("cardHolder", e.target.value)} />
                </div>
                <div>
                  <label className="label">חברת אשראי</label>
                  <select className="input" value={card.cardBrand} onChange={(e) => setC("cardBrand", e.target.value)}>
                    <option value="">— בחר —</option>
                    {BRANDS.map((b) => (
                      <option key={b} value={b}>
                        {b}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
              {(fixedContactId ?? form.contactId) && (
                <label className="flex items-center gap-2 text-sm">
                  <input type="checkbox" checked={card.saveCard} onChange={(e) => setC("saveCard", e.target.checked)} />
                  שמור את הכרטיס (הטוקן) לחיובים עתידיים
                </label>
              )}
            </div>
          )}
          </>
          )}
        </div>
      )}

      {isCredit && (!isEdit || (editCreditCharge && chargeNow)) && (
        <ReceiptNameFields value={receipt} onChange={setReceipt} />
      )}

      <div>
        <label className="label">הערה</label>
        <textarea
          className="input"
          rows={2}
          value={form.comment ?? ""}
          onChange={(e) => set("comment", e.target.value)}
        />
      </div>

      {/* Non-credit new obligation: record the received payment inline. */}
      {!isCredit && !isEdit && (
        <div className="rounded-2xl border border-emerald-100 bg-gradient-to-br from-emerald-50/70 to-white p-4 shadow-soft">
          <div className="flex items-center justify-between gap-3">
            <span className="flex items-center gap-2 text-sm font-semibold text-slate-700">
              <span className="text-lg">🧾</span>
              רשום תשלום שהתקבל (עסקה)
            </span>
            <button
              type="button"
              role="switch"
              aria-checked={recordTx}
              onClick={() => setRecordTx(!recordTx)}
              className={`relative h-6 w-11 shrink-0 rounded-full transition-colors ${
                recordTx ? "bg-emerald-500" : "bg-slate-300"
              }`}
            >
              <span
                className={`absolute top-0.5 h-5 w-5 rounded-full bg-white shadow transition-all ${
                  recordTx ? "left-0.5" : "right-0.5"
                }`}
              />
            </button>
          </div>
          {recordTx && (
            <div className="mt-3 grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="label">סכום העסקה (₪)</label>
                <input
                  type="number"
                  step="0.01"
                  className="input"
                  placeholder={String(form.recurringAmount ?? 0)}
                  value={txAmount}
                  onChange={(e) => setTxAmount(e.target.value)}
                />
              </div>
              <div>
                <label className="label">תאריך העסקה</label>
                <input
                  type="date"
                  className="input"
                  value={txDate}
                  onChange={(e) => setTxDate(e.target.value)}
                />
              </div>
            </div>
          )}
          <p className="mt-2 text-xs text-gray-400">
            אם ריק — יירשם סכום ההתחייבות. באשראי אין צורך: קשר שולח את העסקאות אוטומטית.
          </p>
        </div>
      )}

      {chargesViaKesher && (
        <p className="text-xs text-amber-600">
          {startsInFuture
            ? "⚠️ שמירה תשלח את החיוב לקשר עם תאריך החיוב שנבחר — קשר תבצע אותו אוטומטית באותו תאריך (לא כעת)."
            : isRecurringCredit
              ? "⚠️ שמירה תקים הוראת קבע בקשר. החיוב הראשון יתבצע מיד (תאריך ההתחלה הוא היום)."
              : "⚠️ שמירה תבצע חיוב בפועל בקשר כעת ותרשום את העסקה."}
        </p>
      )}

      {error && <p className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">{error}</p>}
      {askKesher ? (
        <div className="rounded-xl border border-brand-200 bg-brand-50/60 p-4">
          <p className="mb-1 text-sm font-bold text-slate-800">ההתחייבות מקושרת לקשר — היכן לשמור את השינוי?</p>
          <p className="mb-3 text-xs text-slate-500">
            "רק במערכת" — השינוי יישמר אצלך בלבד ולא יישלח לקשר. "גם בקשר" — יעודכן גם בהוראת הקבע בקשר.
          </p>
          <div className="flex flex-wrap justify-end gap-2">
            <button type="button" className="btn-secondary !px-4" onClick={() => setAskKesher(false)} disabled={saving}>
              חזרה
            </button>
            <button type="button" className="btn-secondary !px-5" onClick={() => doSave(true)} disabled={saving}>
              {saving ? "שומר…" : "רק במערכת"}
            </button>
            <button type="button" className="btn-primary !px-5" onClick={() => doSave(false)} disabled={saving}>
              {saving ? "שומר…" : "גם בקשר"}
            </button>
          </div>
        </div>
      ) : (
        <div className="flex justify-end gap-2 border-t border-slate-100 pt-4">
          <button type="button" className="btn-secondary !px-6" onClick={onCancel}>
            ביטול
          </button>
          <button
            type="submit"
            className={`!px-6 ${(chargesViaKesher && !startsInFuture) || (editCreditCharge && chargeNow) ? "btn-danger" : "btn-primary"}`}
            disabled={saving}
          >
            {saving
              ? "מעבד…"
              : startsInFuture && chargesViaKesher
                ? "קבע חיוב בקשר לתאריך"
                : isRecurringCredit
                  ? "הקם הוראת קבע בקשר"
                  : chargesViaKesher
                    ? "בצע עסקה"
                    : editCreditCharge && chargeNow
                      ? "שמור וחייב בכרטיס"
                      : "שמירה"}
          </button>
        </div>
      )}
    </form>
  );
}
