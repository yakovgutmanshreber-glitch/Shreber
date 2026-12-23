"use client";

import { useEffect, useState } from "react";
import { api } from "@/lib/client";
import { PAYMENT_METHOD, CURRENCY, OBLIGATION_KIND } from "@/lib/constants";
import type { SavedCard } from "@/components/ObligationForm";
import { ReceiptNameFields, EMPTY_RECEIPT, receiptBody, type ReceiptNameValue } from "@/components/ReceiptNameFields";
import { AmountInput } from "@/components/AmountInput";

interface ObligationOption {
  id: number;
  kind?: string;
  category?: { category: string } | null;
  recurringAmount?: number;
}

interface CategoryOption {
  id: number;
  mainCategory: string;
  category: string;
  scopes?: string[];
}

interface ContactOption {
  id: number;
  firstName: string;
  lastName: string | null;
  phone: string | null;
}

export interface TransactionData {
  id?: number;
  kind?: string;
  contactId?: number | null;
  obligationId?: number | null;
  categoryId?: number | null;
  amount?: number;
  currency?: number;
  amountIls?: number | null;
  transactionDate?: string;
  transactionType?: string;
  chargeOptionType?: string;
  comment?: string | null;
  bank?: string | null;
  branch?: string | null;
  account?: string | null;
  receiptDocNumber?: string | null;
  transferredTo?: string | null;
  source?: string;
}

export function TransactionForm({
  transaction,
  fixedContactId,
  fixedKind,
  fixedObligationId,
  contactCards = [],
  onSaved,
  onCancel,
}: {
  transaction?: TransactionData;
  fixedContactId?: number | null;
  fixedKind?: "income" | "expense";
  fixedObligationId?: number | null;
  obligations?: ObligationOption[];
  contactCards?: SavedCard[];
  onSaved: () => void;
  onCancel: () => void;
}) {
  const isEdit = Boolean(transaction?.id);
  const [cardMode, setCardMode] = useState<"existing" | "new">(
    contactCards.length > 0 ? "existing" : "new",
  );
  const [selectedCardId, setSelectedCardId] = useState<number | "">(
    contactCards.find((c) => c.isDefault)?.id ?? contactCards[0]?.id ?? "",
  );
  const [card, setCard] = useState({ cardNumber: "", cardExpiry: "", cvv: "", cardHolder: "", cardBrand: "", saveCard: true });
  const [receipt, setReceipt] = useState<ReceiptNameValue>(EMPTY_RECEIPT);
  const [categories, setCategories] = useState<CategoryOption[]>([]);
  // "שייך ללקוח" — link a standalone entry to a customer (contact). Searchable picker.
  const [contacts, setContacts] = useState<ContactOption[]>([]);
  const [contactId, setContactId] = useState<number | "">(transaction?.contactId ?? "");
  const [contactQuery, setContactQuery] = useState("");
  const [contactOpen, setContactOpen] = useState(false);
  // Two-step category picker: pick קטגוריה ראשית, then the קטגוריה under it.
  const [mainCat, setMainCat] = useState("");
  const [form, setForm] = useState({
    kind: transaction?.kind ?? fixedKind ?? "income",
    obligationId:
      fixedObligationId != null
        ? String(fixedObligationId)
        : transaction?.obligationId != null
          ? String(transaction.obligationId)
          : "",
    categoryId: transaction?.categoryId != null ? String(transaction.categoryId) : "",
    amount: transaction?.amount ?? 0,
    currency: transaction?.currency ?? 1,
    transactionDate: (transaction?.transactionDate ?? new Date().toISOString()).slice(0, 10),
    transactionType: transaction?.transactionType ?? "debit",
    chargeOptionType: transaction?.chargeOptionType ?? "cash",
    comment: transaction?.comment ?? "",
    bank: transaction?.bank ?? "",
    branch: transaction?.branch ?? "",
    account: transaction?.account ?? "",
    receiptDocNumber: transaction?.receiptDocNumber ?? "",
    transferredTo: transaction?.transferredTo ?? "",
  });
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  function set(k: string, v: unknown) {
    setForm((f) => ({ ...f, [k]: v }));
  }

  // Load categories for the "שייך לקטגוריה" picker (only shown for standalone/manual entries).
  useEffect(() => {
    if (fixedObligationId != null) return;
    api<CategoryOption[]>("/api/categories").then(setCategories).catch(() => {});
  }, [fixedObligationId]);

  // When editing, preselect the main category from the already-chosen category.
  useEffect(() => {
    if (!mainCat && form.categoryId) {
      const cat = categories.find((c) => String(c.id) === String(form.categoryId));
      if (cat) setMainCat(cat.mainCategory);
    }
  }, [categories, form.categoryId, mainCat]);

  // "שייך ללקוח" is offered only when EDITING an existing standalone record — not
  // while first creating it via "+ עסקה ידנית" (link a customer afterwards).
  const showContactSelect = isEdit && fixedContactId == null && fixedObligationId == null;
  useEffect(() => {
    if (!showContactSelect) return;
    api<ContactOption[]>("/api/contacts").then(setContacts).catch(() => {});
  }, [showContactSelect]);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setSaving(true);
    try {
      const body = {
        ...form,
        contactId: fixedContactId ?? (contactId ? Number(contactId) : null),
        obligationId:
          fixedObligationId != null
            ? fixedObligationId
            : form.obligationId
              ? Number(form.obligationId)
              : null,
        categoryId: form.categoryId ? Number(form.categoryId) : null,
        kind: fixedKind ?? form.kind,
      };
      if (isEdit) {
        await api(`/api/transactions/${transaction!.id}`, { method: "PATCH", body });
      } else if (chargesViaKesher) {
        // Credit card on an obligation → charge via Kesher, then record the tx.
        if (cardMode === "existing" && !selectedCardId) throw new Error("יש לבחור כרטיס");
        await api(`/api/obligations/${fixedObligationId}/charge-balance`, {
          method: "POST",
          body: {
            amount: form.amount,
            startDate: form.transactionDate || undefined, // future date = held in Kesher until then
            ...receiptBody(receipt),
            ...(cardMode === "existing"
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
      } else {
        // Manual entry — skips the Kesher API entirely (spec §5).
        await api("/api/transactions", { method: "POST", body: { ...body, source: "manual" } });
      }
      onSaved();
    } catch (err) {
      setError(err instanceof Error ? err.message : "שגיאה");
    } finally {
      setSaving(false);
    }
  }

  const isBank = form.chargeOptionType === "bank";
  const isCredit = form.chargeOptionType === "credit";
  const isExpense = (fixedKind ?? form.kind) === "expense";
  const categoryScope = isExpense ? "expense" : "income";
  const visibleCategories = categories.filter((c) => c.scopes?.includes(categoryScope) ?? true);
  // Two-step category: a main with >1 entry opens the sub dropdown; a single-entry
  // main IS the category (selected directly, no sub dropdown).
  const subsOfMain = mainCat ? visibleCategories.filter((c) => c.mainCategory === mainCat) : [];
  const showSubDropdown = subsOfMain.length > 1;
  // Credit on an obligation → charge via Kesher (needs an obligation to attach to).
  const chargesViaKesher = !isEdit && isCredit && fixedObligationId != null;
  const setC = (k: keyof typeof card, v: unknown) => setCard((c) => ({ ...c, [k]: v }));
  const showCategorySelect = fixedObligationId == null;

  const contactName = (c: ContactOption) => `${c.firstName} ${c.lastName ?? ""}`.trim();
  const selectedContact = contacts.find((c) => c.id === contactId) ?? null;
  // Match every typed word against the name + phone (order-independent).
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

  return (
    <form onSubmit={submit} className="space-y-4">
      {isEdit && transaction?.source === "api" && (
        <p className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-800">
          ⚠️ עסקה זו התקבלה מקשר. לא ניתן לשנות עסקה שכבר בוצעה בקשר — עריכה כאן תשנה רק את העותק המקומי ותצא מסנכרון עם קשר.
        </p>
      )}
      {!isEdit &&
        (chargesViaKesher ? (
          <p className="rounded-lg bg-red-50 px-3 py-2 text-xs text-red-700">
            💳 חיוב בפועל בקשר על הכרטיס שנבחר, בסכום שהוזן. העסקה תירשם אוטומטית.
          </p>
        ) : (
          <p className="rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-700">
            עסקה ידנית נרשמת ישירות במערכת ואינה נשלחת לקשר.
          </p>
        ))}
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        {!fixedKind && (
          <div>
            <label className="label">סוג</label>
            <select className="input" value={form.kind} onChange={(e) => set("kind", e.target.value)}>
              {Object.entries(OBLIGATION_KIND).map(([v, l]) => (
                <option key={v} value={v}>
                  {l}
                </option>
              ))}
            </select>
          </div>
        )}
        {showContactSelect && (
          <div>
            <label className="label">שייך ללקוח</label>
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
                    setContactId("");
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
                  placeholder="חיפוש לקוח לפי שם או טלפון…"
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
                            setContactId(c.id);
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
        {showCategorySelect && (
          <div>
            <label className="label">קטגוריה ראשית</label>
            <select
              className="input"
              value={mainCat}
              onChange={(e) => {
                const m = e.target.value;
                setMainCat(m);
                const subs = visibleCategories.filter((c) => c.mainCategory === m);
                set("categoryId", subs.length === 1 ? String(subs[0].id) : "");
              }}
            >
              <option value="">— בחר —</option>
              {[...new Set(visibleCategories.map((c) => c.mainCategory))]
                .sort((a, b) => a.localeCompare(b, "he", { numeric: true }))
                .map((m) => (
                  <option key={m} value={m}>
                    {m}
                  </option>
                ))}
            </select>
          </div>
        )}
        {showCategorySelect && showSubDropdown && (
          <div>
            <label className="label">שייך לקטגוריה</label>
            <select
              className="input"
              value={form.categoryId}
              onChange={(e) => set("categoryId", e.target.value)}
            >
              <option value="">— בחר —</option>
              {subsOfMain
                .sort((a, b) => a.category.localeCompare(b.category, "he", { numeric: true }))
                .map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.category}
                  </option>
                ))}
            </select>
          </div>
        )}
        <div>
          <label className="label">סכום</label>
          <AmountInput
            className="input"
            value={form.amount}
            onChange={(n) => set("amount", n)}
            required
          />
        </div>
        <div>
          <label className="label">מטבע</label>
          <select
            className="input"
            value={form.currency}
            onChange={(e) => set("currency", Number(e.target.value))}
          >
            {Object.entries(CURRENCY).map(([v, l]) => (
              <option key={v} value={v}>
                {l}
              </option>
            ))}
          </select>
        </div>
        <div>
          <label className="label">תאריך</label>
          <input
            type="date"
            className="input"
            value={form.transactionDate}
            onChange={(e) => set("transactionDate", e.target.value)}
          />
        </div>
        <div>
          <label className="label">אמצעי תשלום</label>
          <select
            className="input"
            value={form.chargeOptionType}
            onChange={(e) => set("chargeOptionType", e.target.value)}
          >
            {Object.entries(PAYMENT_METHOD).filter(([v]) => v !== "bit").map(([v, l]) => (
              <option key={v} value={v}>
                {l}
              </option>
            ))}
          </select>
        </div>
        <div>
          {/* income: from whom the money came; expense: to whom it went */}
          <label className="label">{isExpense ? "עבר ל" : "עבר מי"}</label>
          <input
            className="input"
            value={form.transferredTo ?? ""}
            onChange={(e) => set("transferredTo", e.target.value)}
          />
        </div>
      </div>

      {isBank && (
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          <div>
            <label className="label">בנק</label>
            <input className="input" value={form.bank ?? ""} onChange={(e) => set("bank", e.target.value)} />
          </div>
          <div>
            <label className="label">סניף</label>
            <input className="input" value={form.branch ?? ""} onChange={(e) => set("branch", e.target.value)} />
          </div>
          <div>
            <label className="label">חשבון</label>
            <input className="input" value={form.account ?? ""} onChange={(e) => set("account", e.target.value)} />
          </div>
        </div>
      )}

      {chargesViaKesher && (
        <div className="rounded-xl border border-brand-100 bg-brand-50/40 p-4">
          <div className="mb-2 text-sm font-semibold text-gray-700">כרטיס לחיוב</div>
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
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="col-span-2">
                <label className="label">מספר כרטיס</label>
                <input className="input" inputMode="numeric" value={card.cardNumber} onChange={(e) => setC("cardNumber", e.target.value)} required />
              </div>
              <div>
                <label className="label">תוקף (MMYY)</label>
                <input className="input" placeholder="1228" maxLength={4} value={card.cardExpiry} onChange={(e) => setC("cardExpiry", e.target.value.replace(/\D/g, "").slice(0, 4))} required />
              </div>
              <div>
                <label className="label">CVV</label>
                <input className="input" inputMode="numeric" maxLength={4} value={card.cvv} onChange={(e) => setC("cvv", e.target.value.replace(/\D/g, "").slice(0, 4))} />
              </div>
              <div className="col-span-2">
                <label className="label">שם בעל הכרטיס</label>
                <input className="input" value={card.cardHolder} onChange={(e) => setC("cardHolder", e.target.value)} />
              </div>
            </div>
          )}
        </div>
      )}

      {chargesViaKesher && <ReceiptNameFields value={receipt} onChange={setReceipt} />}

      <div>
        <label className="label">הערה</label>
        <textarea
          className="input"
          rows={2}
          value={form.comment ?? ""}
          onChange={(e) => set("comment", e.target.value)}
        />
      </div>
      {error && <p className="text-sm text-red-600">{error}</p>}
      <div className="flex justify-end gap-2">
        <button type="button" className="btn-secondary" onClick={onCancel}>
          ביטול
        </button>
        <button type="submit" className="btn-primary" disabled={saving}>
          {saving ? "שומר…" : "שמירה"}
        </button>
      </div>
    </form>
  );
}
