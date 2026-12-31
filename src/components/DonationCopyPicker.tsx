"use client";

import { useEffect, useMemo, useState } from "react";
import { api } from "@/lib/client";
import { formatCurrency, formatDate } from "@/lib/format";
import { Modal } from "@/components/ui";
import { uiAlert } from "@/components/AppDialog";

interface Cand {
  id: number;
  name: string;
  category: string | null;
  isDonationCat: boolean;
  amount: number;
  currency: number;
  paid: number;
  date: string;
  reference: string | null;
}

/** Browse the income obligations that are not in תרומות לפי קטגוריה yet; search, tick, copy. */
export function DonationCopyPicker({
  open,
  onClose,
  gilyonot,
  onDone,
}: {
  open: boolean;
  onClose: () => void;
  gilyonot: { id: number; name: string }[];
  onDone: () => void;
}) {
  const [rows, setRows] = useState<Cand[] | null>(null);
  const [q, setQ] = useState("");
  const [onlyDonation, setOnlyDonation] = useState(true);
  const [sel, setSel] = useState<Set<number>>(new Set());
  const [target, setTarget] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!open) return;
    setRows(null);
    setSel(new Set());
    api<Cand[]>("/api/special-donations/candidates")
      .then(setRows)
      .catch((e) => uiAlert(e instanceof Error ? e.message : "שגיאה"));
  }, [open]);

  const shown = useMemo(() => {
    const t = q.trim();
    return (rows ?? [])
      .filter((r) => !onlyDonation || r.isDonationCat)
      .filter(
        (r) =>
          !t ||
          r.name.includes(t) ||
          (r.category ?? "").includes(t) ||
          (r.reference ?? "").includes(t) ||
          String(r.amount).includes(t),
      )
      .slice(0, 400);
  }, [rows, q, onlyDonation]);

  const needsTarget = [...sel].some((id) => !rows?.find((r) => r.id === id)?.isDonationCat);

  async function copy() {
    setBusy(true);
    try {
      const r = await api<{ created: number; skipped: number }>("/api/special-donations/copy", {
        method: "POST",
        body: { obligationIds: [...sel], categoryId: target ? Number(target) : undefined },
      });
      uiAlert(`הועתקו ${r.created}${r.skipped ? ` · ${r.skipped} דולגו (חסרה קטגוריית יעד)` : ""}`);
      onDone();
      onClose();
    } catch (e) {
      uiAlert(e instanceof Error ? e.message : "שגיאה");
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal open={open} onClose={onClose} title="העתקת התחייבויות לתרומות לפי קטגוריה" wide>
      <div className="mb-3 flex flex-wrap items-center gap-3">
        <input className="input !w-64" placeholder="חיפוש: שם, קטגוריה, אסמכתא, סכום…" value={q} onChange={(e) => setQ(e.target.value)} />
        <label className="flex items-center gap-2 text-sm text-gray-600">
          <input type="checkbox" checked={onlyDonation} onChange={(e) => setOnlyDonation(e.target.checked)} />
          רק בקטגוריות שמסומנות לתרומות
        </label>
        <span className="text-sm text-gray-500">{rows ? `${shown.length} להצגה · ${sel.size} נבחרו` : "טוען…"}</span>
        <button type="button" className="text-sm text-brand-600 hover:underline" onClick={() => setSel(new Set(shown.map((r) => r.id)))}>
          בחר את כל המוצגות
        </button>
        {sel.size > 0 && (
          <button type="button" className="text-sm text-rose-600 hover:underline" onClick={() => setSel(new Set())}>
            נקה בחירה
          </button>
        )}
      </div>
      <div className="max-h-[55vh] overflow-y-auto rounded-xl border border-gray-100">
        {rows && shown.length === 0 && <p className="p-4 text-sm text-gray-400">אין התחייבויות מתאימות.</p>}
        {shown.map((r) => (
          <label key={r.id} className="flex cursor-pointer items-center gap-3 border-b border-gray-50 px-3 py-2 text-sm last:border-0 hover:bg-gray-50">
            <input
              type="checkbox"
              checked={sel.has(r.id)}
              onChange={() =>
                setSel((p) => {
                  const n = new Set(p);
                  if (n.has(r.id)) n.delete(r.id);
                  else n.add(r.id);
                  return n;
                })
              }
            />
            <span className="w-44 shrink-0 truncate font-medium">{r.name}</span>
            <span className="min-w-0 flex-1 truncate text-gray-500">{r.category ?? "ללא קטגוריה"}</span>
            <span className="num w-24 shrink-0 text-gray-500">{formatDate(r.date)}</span>
            <span className="num w-28 shrink-0 font-semibold">{formatCurrency(r.amount, r.currency)}</span>
            <span className={`num w-28 shrink-0 ${r.paid > 0 ? "text-emerald-600" : "text-gray-300"}`}>שולם {formatCurrency(r.paid, r.currency)}</span>
            <span className="num w-16 shrink-0 text-xs text-gray-400">{r.reference ?? "ידני"}</span>
          </label>
        ))}
      </div>
      {needsTarget && (
        <div className="mt-3">
          <label className="label">בחרת התחייבויות שהקטגוריה שלהן לא מסומנת לתרומות — לאיזו קטגוריה להעביר אותן?</label>
          <select className="input !w-auto min-w-[14rem]" value={target} onChange={(e) => setTarget(e.target.value)}>
            <option value="">— בחר קטגוריה —</option>
            {gilyonot.map((g) => (
              <option key={g.id} value={g.id}>
                {g.name}
              </option>
            ))}
          </select>
          <p className="mt-1 text-xs text-amber-700">ההתחייבות והעסקאות שלה יעברו לקטגוריה הזאת בכל האתר.</p>
        </div>
      )}
      <div className="mt-4 flex gap-2">
        <button className="btn-primary" disabled={busy || sel.size === 0 || (needsTarget && !target)} onClick={copy}>
          {busy ? "מעתיק…" : `העתק ${sel.size || ""} נבחרות`}
        </button>
        <button className="btn-secondary" onClick={onClose}>
          סגור
        </button>
      </div>
    </Modal>
  );
}
