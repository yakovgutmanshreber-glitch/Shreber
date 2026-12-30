"use client";

import { useEffect, useState, useCallback } from "react";
import { api, peek } from "@/lib/client";
import { usePersistedState } from "@/lib/usePersistedState";
import { formatCurrency } from "@/lib/format";
import { Modal, PageHeader, EmptyState, ConfirmButton } from "@/components/ui";
import { confirmDialog, uiAlert } from "@/components/AppDialog";
import { AmountInput } from "@/components/AmountInput";

interface Category {
  id: number;
  mainCategory: string;
  category: string;
  defaultPrice: number;
  note?: string | null;
  scopes?: string[];
}

// Where a category may be selected. Order = display order in the form.
const SCOPE_OPTIONS: { value: string; label: string }[] = [
  { value: "income", label: "הכנסות" },
  { value: "expense", label: "הוצאות" },
  { value: "contact", label: "דף איש קשר" },
  { value: "donations", label: "תרומות לפי קטגוריה" },
];
const ALL_SCOPES = SCOPE_OPTIONS.map((s) => s.value);
const scopeLabel = (v: string) => SCOPE_OPTIONS.find((s) => s.value === v)?.label ?? v;

export default function CategoriesPage() {
  const [categories, setCategories] = useState<Category[]>(() => peek<Category[]>("/api/categories") ?? []);
  const [loading, setLoading] = useState(() => peek("/api/categories") === undefined);
  const [modalOpen, setModalOpen] = useState(false);
  const [editing, setEditing] = useState<Category | null>(null);

  const load = useCallback(async () => {
    setCategories(await api<Category[]>("/api/categories"));
    setLoading(false);
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  async function remove(id: number) {
    setCategories((prev) => prev.filter((c) => c.id !== id));
    await api(`/api/categories/${id}`, { method: "DELETE" }).catch(() => {});
    load();
  }

  // Multi-select delete.
  const [selecting, setSelecting] = useState(false);
  const [sel, setSel] = useState<Set<number>>(new Set());
  const toggleSel = (id: number) =>
    setSel((p) => {
      const n = new Set(p);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      return n;
    });
  async function deleteSelected() {
    const ids = [...sel];
    if (ids.length === 0) return;
    try {
      const pv = await api<{ count: number; inUse: { name: string; refs: number }[] }>("/api/categories/bulk-delete", {
        method: "POST",
        body: { ids, preview: true },
      });
      const warn = pv.inUse.length
        ? `\n\nשים לב: ${pv.inUse.length} מהן בשימוש. התחייבויות ועסקאות יישארו בלי קטגוריה, אבל שורות של תרומות לפי קטגוריה בקטגוריות האלה יימחקו:\n` +
          pv.inUse.slice(0, 15).map((x) => `${x.name} (${x.refs})`).join("\n") +
          (pv.inUse.length > 15 ? "\nועוד…" : "")
        : "";
      if (!(await confirmDialog(`למחוק ${pv.count} קטגוריות?${warn}`, { danger: true, confirmLabel: "מחק" }))) return;
      const r = await api<{ deleted: number }>("/api/categories/bulk-delete", { method: "POST", body: { ids } });
      uiAlert(`נמחקו ${r.deleted} קטגוריות`);
      setSel(new Set());
      setSelecting(false);
      load();
    } catch (e) {
      uiAlert(e instanceof Error ? e.message : "שגיאה");
    }
  }

  // Main-category groups collapse like tabs; the גיליון group starts collapsed.
  const [openMap, setOpenMap] = usePersistedState<Record<string, boolean>>("cat:open", {});
  const isGilyonMain = (m: string) => m === "גיליון" || m === "גליון";
  const isOpen = (m: string) => openMap[m] ?? !isGilyonMain(m);

  const grouped = categories.reduce<Record<string, Category[]>>((acc, c) => {
    // "גליון" and "גיליון" are the same group.
    const key = c.mainCategory === "גליון" ? "גיליון" : c.mainCategory;
    (acc[key] ??= []).push(c);
    return acc;
  }, {});

  return (
    <div>
      <PageHeader
        title="קטגוריות"
        subtitle="ניהול קטגוריות ראשיות, תת-קטגוריות ומחירי ברירת מחדל"
        action={
          <div className="flex gap-2">
          <button
            className={selecting ? "btn-primary" : "btn-secondary"}
            onClick={() => {
              setSelecting((v) => !v);
              setSel(new Set());
            }}
          >
            {selecting ? "סיום בחירה" : "בחירה מרובה"}
          </button>
          <button
            className="btn-secondary"
            onClick={async () => {
              try {
                const pv = await api<{ rename: { from: string; to: string } | null; add: string[]; skipped: string[]; remove: string[] }>(
                  "/api/categories/add-parshiot",
                  { method: "POST", body: { preview: true } },
                );
                const msg =
                  `תצוגה מקדימה, לפי הסדר:\n` +
                  (pv.rename ? `\nשינוי שם: ${pv.rename.from}  ←  ${pv.rename.to}\n` : "") +
                  `\nיתווספו ${pv.add.length}:\n${pv.add.join("\n")}` +
                  (pv.skipped.length ? `\n\nכבר קיימות בדיוק בשם הזה (ידולגו): ${pv.skipped.length}` : "") +
                  (pv.remove.length ? `\n\nיימחקו ${pv.remove.length} כפילויות קודמות בלי מספר (ללא שימוש):\n${pv.remove.join("\n")}` : "") +
                  `\n\nלהעלות?`;
                if (!(await confirmDialog(msg, { confirmLabel: "העלה" }))) return;
                const r = await api<{ renamed: boolean; created: number; removed: number }>("/api/categories/add-parshiot", { method: "POST", body: {} });
                uiAlert(`נוספו ${r.created} קטגוריות, נמחקו ${r.removed} כפילויות.${r.renamed ? " השנה נוספה ל-321." : ""}`);
                load();
              } catch (e) {
                uiAlert(e instanceof Error ? e.message : "שגיאה");
              }
            }}
          >
            + פרשיות תשפ"ז
          </button>
          <button
            className="btn-primary"
            onClick={() => {
              setEditing(null);
              setModalOpen(true);
            }}
          >
            + קטגוריה חדשה
          </button>
          </div>
        }
      />

      {loading ? (
        <div className="card p-8 text-center text-gray-400">טוען…</div>
      ) : categories.length === 0 ? (
        <EmptyState message="אין קטגוריות" />
      ) : (
        <div className="space-y-6">
          {Object.entries(grouped).map(([main, items]) => (
            <div key={main} className="card overflow-hidden">
              <button
                type="button"
                onClick={() => setOpenMap((m) => ({ ...m, [main]: !isOpen(main) }))}
                className="flex w-full items-center gap-2 bg-gradient-to-b from-brand-500 to-brand-600 px-4 py-2.5 text-right font-semibold text-white transition-colors hover:from-brand-500 hover:to-brand-700"
              >
                <span className="text-white/60">{isOpen(main) ? "▾" : "▸"}</span>
                {isGilyonMain(main) ? "גליונות" : main}
                <span className="text-xs font-normal text-white/60">({items.length})</span>
                {selecting && (
                  <span
                    className="mr-auto rounded bg-white/20 px-2 py-0.5 text-xs font-medium hover:bg-white/30"
                    onClick={(e) => {
                      e.stopPropagation();
                      setSel((p) => {
                        const n = new Set(p);
                        const all = items.every((c) => n.has(c.id));
                        items.forEach((c) => (all ? n.delete(c.id) : n.add(c.id)));
                        return n;
                      });
                      if (!isOpen(main)) setOpenMap((m) => ({ ...m, [main]: true }));
                    }}
                  >
                    {items.every((c) => sel.has(c.id)) ? "בטל בחירת הכל" : "בחר הכל"}
                  </span>
                )}
              </button>
              {isOpen(main) && (
              <table className="w-full">
                <tbody className="divide-y divide-gray-100">
                  {items.map((c) => (
                    <tr key={c.id} className="hover:bg-gray-50">
                      {selecting && (
                        <td className="td w-8">
                          <input type="checkbox" checked={sel.has(c.id)} onChange={() => toggleSel(c.id)} />
                        </td>
                      )}
                      <td className="td font-medium">
                        {c.category}
                        {c.note && <div className="whitespace-pre-wrap text-xs font-normal text-gray-400">{c.note}</div>}
                        {c.scopes && c.scopes.length < ALL_SCOPES.length && (
                          <div className="mt-1 flex flex-wrap gap-1">
                            {c.scopes.map((s) => (
                              <span key={s} className="rounded bg-brand-50 px-1.5 py-0.5 text-[10px] font-medium text-brand-600">
                                {scopeLabel(s)}
                              </span>
                            ))}
                          </div>
                        )}
                      </td>
                      <td className="td text-gray-600">{formatCurrency(c.defaultPrice)}</td>
                      <td className="td text-left">
                        <button
                          className="text-sm text-brand-600 hover:underline"
                          onClick={() => {
                            setEditing(c);
                            setModalOpen(true);
                          }}
                        >
                          עריכה
                        </button>
                        <ConfirmButton
                          className="mr-3 text-sm text-red-600 hover:underline"
                          message={`למחוק את הקטגוריה "${c.category}"?`}
                          onConfirm={() => remove(c.id)}
                        >
                          מחיקה
                        </ConfirmButton>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
              )}
            </div>
          ))}
        </div>
      )}

      {selecting && sel.size > 0 && (
        <div className="fixed bottom-4 left-1/2 z-40 flex -translate-x-1/2 items-center gap-4 rounded-xl bg-gray-900 px-5 py-3 text-white shadow-2xl">
          <span className="text-sm">{sel.size} נבחרו</span>
          <button className="btn-danger" onClick={deleteSelected}>
            מחק נבחרות
          </button>
          <button className="text-sm text-gray-300 hover:underline" onClick={() => setSel(new Set())}>
            נקה
          </button>
        </div>
      )}

      <Modal
        open={modalOpen}
        onClose={() => setModalOpen(false)}
        title={editing ? "עריכת קטגוריה" : "קטגוריה חדשה"}
      >
        <CategoryForm
          category={editing}
          onSaved={() => {
            setModalOpen(false);
            load();
          }}
          onCancel={() => setModalOpen(false)}
        />
      </Modal>
    </div>
  );
}

// Text field with a dropdown of the existing main categories. Opens on click; typing a new name is enough to create a new main category.
function MainCategoryField({
  value,
  onChange,
  options,
}: {
  value: string;
  onChange: (v: string) => void;
  options: string[];
}) {
  const [open, setOpen] = useState(false);
  const q = value.trim();
  const hits = options.filter((o) => o.includes(q));
  const isNew = q !== "" && !options.includes(q);
  return (
    <div className="relative">
      <input
        className="input"
        autoComplete="off"
        value={value}
        onClick={() => setOpen(true)}
        onBlur={() => setOpen(false)}
        onChange={(e) => {
          onChange(e.target.value);
          setOpen(true);
        }}
        required
      />
      {open && (hits.length > 0 || isNew) && (
        <div className="absolute z-20 w-full rounded-lg border border-gray-200 bg-white shadow-xl">
          <div className="max-h-52 overflow-y-auto overscroll-contain">
            {hits.map((o) => (
              <button
                key={o}
                type="button"
                className={`block w-full px-3 py-2 text-right text-sm hover:bg-gray-50 ${o === value ? "bg-brand-50 font-semibold" : ""}`}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => {
                  onChange(o);
                  setOpen(false);
                }}
              >
                {o}
              </button>
            ))}
          </div>
          {isNew && (
            <p className="border-t border-gray-100 px-3 py-2 text-xs text-emerald-700">
              ✚ ייווצר חדש: &quot;{q}&quot;
            </p>
          )}
        </div>
      )}
    </div>
  );
}

function CategoryForm({
  category,
  onSaved,
  onCancel,
}: {
  category: Category | null;
  onSaved: () => void;
  onCancel: () => void;
}) {
  const [form, setForm] = useState({
    mainCategory: category?.mainCategory ?? "",
    category: category?.category ?? "",
    defaultPrice: category?.defaultPrice ?? 0,
    note: category?.note ?? "",
    scopes: category?.scopes ?? ALL_SCOPES,
  });

  const toggleScope = (v: string) =>
    setForm((f) => ({
      ...f,
      scopes: f.scopes.includes(v) ? f.scopes.filter((s) => s !== v) : [...f.scopes, v],
    }));
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  // גיליון: an extra "פרשת" field, pre-filled with the word, appended to the name.
  const isGilyon = form.mainCategory === "גיליון" || form.mainCategory === "גליון";
  const [parsha, setParsha] = useState("פרשת ");

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setSaving(true);
    try {
      const p = parsha.trim();
      const extra = isGilyon && p !== "" && p !== "פרשת" && !form.category.includes(p) ? ` ${p}` : "";
      const body = { ...form, category: `${form.category.trim()}${extra}` };
      if (category) {
        await api(`/api/categories/${category.id}`, { method: "PATCH", body });
      } else {
        await api("/api/categories", { method: "POST", body });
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
      <div>
        <label className="label">קטגוריה ראשית *</label>
        <MainCategoryField
          value={form.mainCategory}
          onChange={(v) => setForm((f) => ({ ...f, mainCategory: v }))}
          options={[...new Set((peek<Category[]>("/api/categories") ?? []).map((c) => (c.mainCategory === "גליון" ? "גיליון" : c.mainCategory)))]}
        />
        <p className="mt-1 text-xs text-gray-400">בחר מהרשימה, או הקלד שם חדש כדי ליצור קטגוריה ראשית חדשה.</p>
      </div>
      <div>
        <label className="label">קטגוריה *</label>
        <input
          className="input"
          value={form.category}
          onChange={(e) => setForm((f) => ({ ...f, category: e.target.value }))}
          required
        />
      </div>
      {isGilyon && (
        <div>
          <label className="label">פרשת</label>
          <div className="relative">
            <input
              className="input pl-9"
              value={parsha}
              onChange={(e) => setParsha(e.target.value)}
              placeholder="פרשת …"
            />
            {parsha !== "" && (
              <button
                type="button"
                title="מחיקה"
                className="absolute left-2 top-1/2 -translate-y-1/2 rounded px-1.5 text-gray-400 hover:text-red-600"
                onClick={() => setParsha("")}
              >
                ✕
              </button>
            )}
          </div>
          <p className="mt-1 text-xs text-gray-400">יתווסף לשם הגיליון. אפשר למחוק או להשאיר ריק.</p>
        </div>
      )}
      <div>
        <label className="label">מחיר ברירת מחדל (₪)</label>
        <AmountInput
          className="input"
          value={form.defaultPrice}
          onChange={(n) => setForm((f) => ({ ...f, defaultPrice: n }))}
        />
      </div>
      <div>
        <label className="label">שיוך — היכן הקטגוריה תופיע</label>
        <div className="flex flex-wrap gap-2">
          {SCOPE_OPTIONS.map((s) => {
            const on = form.scopes.includes(s.value);
            return (
              <button
                type="button"
                key={s.value}
                onClick={() => toggleScope(s.value)}
                className={`rounded-lg border px-3 py-1.5 text-sm font-medium transition-colors ${
                  on
                    ? "border-brand-500 bg-brand-50 text-brand-700"
                    : "border-gray-200 bg-white text-gray-400 hover:border-gray-300"
                }`}
              >
                {on ? "✓ " : ""}
                {s.label}
              </button>
            );
          })}
        </div>
        <p className="mt-1 text-xs text-gray-400">הקטגוריה תופיע רק במסכים שסומנו.</p>
      </div>
      <div>
        <label className="label">הערה</label>
        <textarea
          className="input min-h-[70px]"
          value={form.note}
          onChange={(e) => setForm((f) => ({ ...f, note: e.target.value }))}
          placeholder="טקסט חופשי…"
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
