"use client";

import { DonationFiles, uploadFiles, type PendingFile } from "@/components/DonationFiles";
import { isHiddenDonation, cleanNote, parsePaid, composeNote, PAID_METHODS } from "@/lib/donation-hidden";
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

function PayMethodBoxes({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2 text-sm">
      {Object.entries(PAID_METHODS).map(([k, l]) => (
        <label key={k} className="flex items-center gap-1">
          <input type="checkbox" checked={value === k} onChange={() => onChange(value === k ? "" : k)} />
          {l}
        </label>
      ))}
    </div>
  );
}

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
    categoryId: record?.categoryId ?? ("" as number | ""),
    occasion: record?.occasion ?? "",
    amount: record?.amount ?? 0,
    currency: record?.currency ?? 1,
    donationType: record?.donationType ?? "",
    entryDate: (record?.entryDate ?? new Date().toISOString()).slice(0, 10),
    note: cleanNote(record?.note),
  });
  const [paid, setPaid] = useState(parsePaid(record?.note)?.paid ?? 0);
  const [payMethod, setPayMethod] = useState(parsePaid(record?.note)?.method ?? "");
  const [hideFromContact, setHideFromContact] = useState(isHiddenDonation(record?.note));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [contactQuery, setContactQuery] = useState("");
  const [hitLimit, setHitLimit] = useState(30);
  const [hitIdx, setHitIdx] = useState(0);
  // Extra people on the same card (new records only): each is saved as its own row, with its own amount.
  const [extras, setExtras] = useState<{ contact: ContactLite | null; query: string; amount: number; paid: number; method: string; note: string; currency: number; files: PendingFile[] }[]>([]);
  const patchExtra = (i: number, p: Partial<{ contact: ContactLite | null; query: string; amount: number; paid: number; method: string; note: string; currency: number; files: PendingFile[] }>) =>
    setExtras((xs) => xs.map((x, j) => (j === i ? { ...x, ...p } : x)));
  const set = (k: keyof typeof form, v: unknown) => setForm((f) => ({ ...f, [k]: v }));

  const selectedContact = contacts.find((c) => c.id === form.contactId);
  // Word-based search: every typed word must appear somewhere in the name/phone,
  // in any order — so "ישראל פינקלשטיין" still finds "ישראל משה פינקלשטיין".
  const contactWords = contactQuery.trim().split(/\s+/).filter(Boolean);
  const allHits = contactWords.length
    ? contacts.filter((c) => {
        const hay = `${fullName(c)} ${c.phone ?? ""}`;
        return contactWords.every((w) => hay.includes(w));
      })
    : [];
  const contactHits = allHits.slice(0, hitLimit);
  const pickContact = (c: ContactLite) => {
    set("contactId", c.id);
    setContactQuery("");
    setHitLimit(30);
    setHitIdx(0);
  };

  const [files, setFiles] = useState<PendingFile[]>([]);
  const [scope, setScope] = useState(-1); // which file box receives a pasted screenshot: -1 = main, else the extra contact

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    if (!form.contactId) return setError("יש לבחור איש קשר");
    if (!form.categoryId) return setError("יש לבחור קטגוריה");
    if (extras.some((x) => !x.contact)) return setError("יש אנשי קשר נוספים שלא נבחרו — בחר או הסר אותם");
    setSaving(true);
    try {
      const body = {
        ...form,
        note: composeNote(form.note, hideFromContact, paid, payMethod),
        contactId: Number(form.contactId),
        categoryId: Number(form.categoryId),
      };
      if (record) await api(`/api/special-donations/${record.id}`, { method: "PATCH", body });
      else {
        const created = await api<{ id: number }>("/api/special-donations", { method: "POST", body });
        if (files.length > 0) await uploadFiles(created.id, files);
        for (const x of extras) {
          const ex = await api<{ id: number }>("/api/special-donations", {
            method: "POST",
            body: { ...body, contactId: x.contact!.id, amount: x.amount, currency: x.currency, note: composeNote(x.note.trim() || form.note, hideFromContact, x.paid, x.method) },
          });
          if (x.files.length > 0) await uploadFiles(ex.id, x.files);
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
    <form onSubmit={submit} className="space-y-4">
      <DonationFiles donationId={record?.id} pending={files} setPending={setFiles} active={scope === -1} />
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <div>
          <label className="label">קטגוריה *</label>
          <select
            className="input"
            value={form.categoryId}
            onChange={(e) => set("categoryId", e.target.value ? Number(e.target.value) : "")}
            required
          >
            <option value="">— בחר קטגוריה —</option>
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
                onChange={(e) => {
                  setContactQuery(e.target.value);
                  setHitLimit(30);
                  setHitIdx(0);
                }}
                onKeyDown={(e) => {
                  if (contactHits.length === 0) return;
                  if (e.key === "ArrowDown") {
                    e.preventDefault();
                    setHitIdx((i) => Math.min(i + 1, contactHits.length - 1));
                  } else if (e.key === "ArrowUp") {
                    e.preventDefault();
                    setHitIdx((i) => Math.max(i - 1, 0));
                  } else if (e.key === "Enter") {
                    e.preventDefault();
                    pickContact(contactHits[Math.min(hitIdx, contactHits.length - 1)]);
                  }
                }}
                placeholder="חפש איש קשר…"
              />
              {contactHits.length > 0 && (
                <div className="mt-1 max-h-60 w-full overflow-y-auto overscroll-contain rounded-lg border border-slate-200 bg-white shadow-lift">
                  {contactHits.map((c, i) => (
                    <button
                      key={c.id}
                      type="button"
                      ref={(el) => {
                        if (el && i === hitIdx) el.scrollIntoView({ block: "nearest" });
                      }}
                      className={`block w-full px-3 py-2 text-right text-sm hover:bg-slate-50 ${i === hitIdx ? "bg-slate-100" : ""}`}
                      onClick={() => pickContact(c)}
                    >
                      {fullName(c)}
                    </button>
                  ))}
                  {allHits.length > contactHits.length && (
                    <button
                      type="button"
                      className="block w-full px-3 py-2 text-center text-sm font-semibold text-brand-600 hover:bg-slate-50"
                      onClick={() => setHitLimit((n) => n + 30)}
                    >
                      הצג עוד ({allHits.length - contactHits.length})
                    </button>
                  )}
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
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <div>
          <label className="label">כמה שולם</label>
          <AmountInput className="input" value={paid} onChange={(n) => setPaid(n)} />
        </div>
        <div>
          <label className="label">איך שולם</label>
          <PayMethodBoxes value={payMethod} onChange={setPayMethod} />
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
      {!record && (
        <div className="rounded-lg border border-slate-200 p-3">
          <div className="mb-2 flex items-center justify-between">
            <span className="text-sm font-semibold">אנשי קשר נוספים באותו כרטיס</span>
            {extras.length === 0 && (
              <button
              type="button"
              className="text-sm text-brand-600 hover:underline"
              onClick={() => setExtras((xs) => [...xs, { contact: null, query: "", amount: form.amount, paid: 0, method: "", note: "", currency: form.currency, files: [] }])}
            >
              + הוסף איש קשר
            </button>
            )}
          </div>
          {extras.length === 0 && (
            <p className="text-xs text-gray-400">כל איש קשר יירשם כשורה נפרדת בגליון, עם אותם פרטים (לרגל, סוג, תאריך, הערה) וסכום משלו. ליד כל סכום: כמה שולם ובאיזה אמצעי.</p>
          )}
          <div className="space-y-2">
            {extras.map((x, i) => {
              const words = x.query.trim().split(/\s+/).filter(Boolean);
              const hits = words.length
                ? contacts.filter((c) => words.every((w) => `${fullName(c)} ${c.phone ?? ""}`.includes(w))).slice(0, 8)
                : [];
              return (
                <div key={i} className="rounded-lg bg-slate-50 p-2" onMouseEnter={() => setScope(i)} onFocusCapture={() => setScope(i)} onMouseLeave={() => setScope(-1)}>
                  <div className="flex items-start gap-2">
                  <div className="relative flex-1">
                    {x.contact ? (
                      <div className="flex items-center justify-between rounded-lg border border-slate-200 px-3 py-2 text-sm">
                        <span>{fullName(x.contact)}</span>
                        <button type="button" className="text-xs text-red-600 hover:underline" onClick={() => patchExtra(i, { contact: null })}>
                          שנה
                        </button>
                      </div>
                    ) : (
                      <>
                        <input
                          className="input"
                          placeholder="חפש איש קשר…"
                          value={x.query}
                          onChange={(e) => patchExtra(i, { query: e.target.value })}
                        />
                        {hits.length > 0 && (
                          <div className="absolute z-20 mt-1 max-h-56 w-full overflow-y-auto rounded-lg border border-slate-200 bg-white shadow-lift">
                            {hits.map((c) => (
                              <button
                                key={c.id}
                                type="button"
                                className="block w-full px-3 py-2 text-right text-sm hover:bg-slate-50"
                                onClick={() => patchExtra(i, { contact: c, query: "" })}
                              >
                                {fullName(c)}
                              </button>
                            ))}
                          </div>
                        )}
                      </>
                    )}
                  </div>
                  <button
                    type="button"
                    className="px-2 py-2 text-sm text-red-600 hover:underline"
                    onClick={() => setExtras((xs) => xs.filter((_, j) => j !== i))}
                  >
                    ✕
                  </button>
                  </div>
                  <div className="mt-2 flex flex-wrap items-end gap-2">
                    <div className="w-28">
                      <label className="text-xs text-gray-500">סכום</label>
                      <AmountInput className="input" value={x.amount} onChange={(n) => patchExtra(i, { amount: n })} />
                    </div>
                    <div className="w-24">
                      <label className="text-xs text-gray-500">מטבע</label>
                      <select className="input" value={x.currency} onChange={(e) => patchExtra(i, { currency: Number(e.target.value) })}>
                        {Object.entries(CURRENCY).map(([v, l]) => (
                          <option key={v} value={v}>
                            {l}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div className="w-28">
                      <label className="text-xs text-gray-500">שולם</label>
                      <AmountInput className="input" value={x.paid} onChange={(n) => patchExtra(i, { paid: n })} />
                    </div>
                    <PayMethodBoxes value={x.method} onChange={(m) => patchExtra(i, { method: m })} />
                  </div>
                  <textarea
                    className="input mt-2 text-sm"
                    rows={2}
                    placeholder="הערה לאיש קשר זה (ריק = ההערה הכללית)"
                    value={x.note}
                    onChange={(e) => patchExtra(i, { note: e.target.value })}
                  />
                  <div className="mt-2">
                    <DonationFiles pending={x.files} setPending={(f) => patchExtra(i, { files: f })} active={scope === i} />
                  </div>
                </div>
              );
            })}
          </div>
          {extras.length > 0 && (
            <button
              type="button"
              className="mt-3 text-sm font-semibold text-brand-600 hover:underline"
              onClick={() => setExtras((xs) => [...xs, { contact: null, query: "", amount: form.amount, paid: 0, method: "", note: "", currency: form.currency, files: [] }])}
            >
              + הוסף איש קשר
            </button>
          )}
        </div>
      )}
      <label className="flex items-center gap-2 text-sm">
        <input type="checkbox" checked={hideFromContact} onChange={(e) => setHideFromContact(e.target.checked)} />
        לא להעלות לאיש קשר (לא יופיע בכרטיס של איש הקשר)
      </label>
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

