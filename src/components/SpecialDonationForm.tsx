"use client";

import { useState } from "react";
import { api } from "@/lib/client";
import { CURRENCY } from "@/lib/constants";
import { AmountInput } from "@/components/AmountInput";

export interface DonationContactLite {
  id: number;
  firstName: string;
  lastName: string | null;
  phone?: string | null;
}
export interface DonationCategoryLite {
  id: number;
  category: string;
}
export interface DonationRecord {
  id: number;
  contactId: number;
  categoryId: number;
  occasion: string | null;
  amount: number;
  currency: number;
  donationType: string | null;
  entryDate: string;
  note: string | null;
}
type ContactLite = DonationContactLite;
type Gilyon = DonationCategoryLite;
type Row = DonationRecord;

const fullName = (c: { firstName: string; lastName: string | null }) =>
  `${c.firstName}${c.lastName ? " " + c.lastName : ""}`;

export function SpecialDonationForm({
  contacts,
  gilyonot,
  defaultGilyonId,
  leregelOptions,
  donationTypeOptions,
  record,
  onSaved,
  onCancel,
}: {
  contacts: ContactLite[];
  gilyonot: Gilyon[];
  defaultGilyonId: number | null;
  leregelOptions: string[];
  donationTypeOptions: string[];
  record: Row | null;
  onSaved: () => void;
  onCancel: () => void;
}) {
  const [form, setForm] = useState({
    contactId: record?.contactId ?? ("" as number | ""),
    categoryId: record?.categoryId ?? defaultGilyonId ?? ("" as number | ""),
    occasion: record?.occasion ?? "",
    amount: record?.amount ?? 0,
    currency: record?.currency ?? 1,
    donationType: record?.donationType ?? "",
    entryDate: (record?.entryDate ?? new Date().toISOString()).slice(0, 10),
    note: record?.note ?? "",
  });
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [contactQuery, setContactQuery] = useState("");
  const set = (k: keyof typeof form, v: unknown) => setForm((f) => ({ ...f, [k]: v }));

  const selectedContact = contacts.find((c) => c.id === form.contactId);
  // Word-based search: every typed word must appear somewhere in the name/phone,
  // in any order — so "ישראל פינקלשטיין" still finds "ישראל משה פינקלשטיין".
  const contactWords = contactQuery.trim().split(/\s+/).filter(Boolean);
  const contactHits = contactWords.length
    ? contacts
        .filter((c) => {
          const hay = `${fullName(c)} ${c.phone ?? ""}`;
          return contactWords.every((w) => hay.includes(w));
        })
        .slice(0, 30)
    : [];

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    if (!form.contactId) return setError("יש לבחור איש קשר");
    if (!form.categoryId) return setError("יש לבחור גיליון");
    setSaving(true);
    try {
      const body = { ...form, contactId: Number(form.contactId), categoryId: Number(form.categoryId) };
      if (record) await api(`/api/special-donations/${record.id}`, { method: "PATCH", body });
      else await api("/api/special-donations", { method: "POST", body });
      onSaved();
    } catch (err) {
      setError(err instanceof Error ? err.message : "שגיאה");
    } finally {
      setSaving(false);
    }
  }

  return (
    <form onSubmit={submit} className="space-y-4">
      <div className="grid grid-cols-2 gap-3">
        <div>
          <label className="label">גיליון *</label>
          <select
            className="input"
            value={form.categoryId}
            onChange={(e) => set("categoryId", e.target.value ? Number(e.target.value) : "")}
            required
          >
            <option value="">— בחר גיליון —</option>
            {gilyonot.map((g) => (
              <option key={g.id} value={g.id}>
                {g.category}
              </option>
            ))}
          </select>
        </div>
        <div>
          <label className="label">איש קשר *</label>
          {selectedContact ? (
            <div className="flex items-center justify-between rounded-lg border border-slate-200 px-3 py-2">
              <span className="text-sm">{fullName(selectedContact)}</span>
              <button
                type="button"
                className="text-xs text-red-600 hover:underline"
                onClick={() => {
                  set("contactId", "");
                  setContactQuery("");
                }}
              >
                שנה
              </button>
            </div>
          ) : (
            <div className="relative">
              <input
                className="input"
                value={contactQuery}
                onChange={(e) => setContactQuery(e.target.value)}
                placeholder="חפש איש קשר…"
              />
              {contactHits.length > 0 && (
                <div className="absolute z-10 mt-1 max-h-60 w-full overflow-auto rounded-lg border border-slate-200 bg-white shadow-lift">
                  {contactHits.map((c) => (
                    <button
                      key={c.id}
                      type="button"
                      className="block w-full px-3 py-2 text-right text-sm hover:bg-slate-50"
                      onClick={() => {
                        set("contactId", c.id);
                        setContactQuery("");
                      }}
                    >
                      {fullName(c)}
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
        <div>
          <label className="label">לרגל</label>
          <select className="input" value={form.occasion} onChange={(e) => set("occasion", e.target.value)}>
            <option value="">— בחר —</option>
            {leregelOptions.map((o) => (
              <option key={o} value={o}>
                {o}
              </option>
            ))}
          </select>
        </div>
        <div>
          <label className="label">סוג</label>
          <select
            className="input"
            value={form.donationType}
            onChange={(e) => set("donationType", e.target.value)}
          >
            <option value="">— בחר —</option>
            {donationTypeOptions.map((o) => (
              <option key={o} value={o}>
                {o}
              </option>
            ))}
          </select>
        </div>
        <div>
          <label className="label">סכום</label>
          <AmountInput
            className="input"
            value={form.amount}
            onChange={(n) => set("amount", n)}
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
            value={form.entryDate}
            onChange={(e) => set("entryDate", e.target.value)}
          />
        </div>
      </div>
      <div>
        <label className="label">הערה</label>
        <textarea
          className="input"
          rows={2}
          value={form.note}
          onChange={(e) => set("note", e.target.value)}
        />
      </div>
      {error && <p className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">{error}</p>}
      <div className="flex justify-end gap-2">
        <button type="button" className="btn-secondary" onClick={onCancel}>
          ביטול
        </button>
        <button type="submit" className="btn-primary" disabled={saving}>
          {saving ? "שומר…" : record ? "עדכון" : "הוספה"}
        </button>
      </div>
    </form>
  );
}

