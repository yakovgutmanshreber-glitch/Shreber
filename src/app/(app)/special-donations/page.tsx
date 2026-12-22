"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { api, peek } from "@/lib/client";
import { usePersistedState } from "@/lib/usePersistedState";
import { formatCurrency, formatDate } from "@/lib/format";
import { CURRENCY } from "@/lib/constants";
import { Modal, EmptyState, ConfirmButton } from "@/components/ui";
import { ListManager } from "@/components/ListManager";
import { AmountInput } from "@/components/AmountInput";

interface ListOption {
  id: number;
  listKey: string;
  value: string;
}

interface ContactLite {
  id: number;
  firstName: string;
  lastName: string | null;
  phone?: string | null;
}
interface ContactSummary {
  obligationTotal: number;
  paid: number;
  hasHok: boolean;
  communications: { date: string; note: string }[];
}
interface Gilyon {
  id: number;
  category: string;
  mainCategory: string;
}
interface Row {
  id: number;
  contactId: number;
  contact: ContactLite;
  categoryId: number;
  category: { id: number; category: string };
  occasion: string | null;
  amount: number;
  currency: number;
  donationType: string | null;
  entryDate: string;
  note: string | null;
  inGilyon: boolean;
  obligationId: number | null;
}

// Sum amounts per currency (a גיליון can mix ₪/$/€…) → "₪100 · $50".
const sumLabel = (rows: { amount: number; currency?: number }[]) => {
  const by = new Map<number, number>();
  for (const r of rows) by.set(r.currency ?? 1, (by.get(r.currency ?? 1) ?? 0) + Number(r.amount));
  return by.size === 0
    ? formatCurrency(0)
    : [...by.entries()].map(([cur, v]) => formatCurrency(v, cur)).join(" · ");
};

const fullName = (c: { firstName: string; lastName: string | null }) =>
  `${c.firstName}${c.lastName ? " " + c.lastName : ""}`;

type SDData = {
  records: Row[];
  gilyonot: Gilyon[];
  latestGilyonId: number | null;
  contactSummaries: Record<number, ContactSummary>;
};

export default function SpecialDonationsPage() {
  // Seed from the last fetch so returning to this tab shows data instantly.
  const cached = peek<SDData>("/api/special-donations");
  const [records, setRecords] = useState<Row[]>(cached?.records ?? []);
  const [gilyonot, setGilyonot] = useState<Gilyon[]>(cached?.gilyonot ?? []);
  const [latestGilyonId, setLatestGilyonId] = useState<number | null>(cached?.latestGilyonId ?? null);
  const [contacts, setContacts] = useState<ContactLite[]>(() => peek<ContactLite[]>("/api/contacts") ?? []);
  const [loading, setLoading] = useState(!cached);
  const [open, setOpen] = useState(false);
  const [manageOpen, setManageOpen] = useState(false);
  const [editing, setEditing] = useState<Row | null>(null);
  const [preselectGilyon, setPreselectGilyon] = useState<number | null>(null); // gilyon for a new record
  const [filterGilyon, setFilterGilyon] = usePersistedState("sd:filterGilyon", ""); // "" = all
  const [onlyInGilyon, setOnlyInGilyon] = usePersistedState("sd:onlyInGilyon", false); // only records that entered the gilyon
  const [options, setOptions] = useState<ListOption[]>(() => peek<ListOption[]>("/api/list-options") ?? []);
  const [summaries, setSummaries] = useState<Record<number, ContactSummary>>(cached?.contactSummaries ?? {});
  const [months, setMonths] = usePersistedState("sd:months", 3); // שיחות window
  const [threshold, setThreshold] = usePersistedState<number | "">("sd:threshold", ""); // obligation amount filter

  const load = useCallback(async () => {
    const [data, cts, opts] = await Promise.all([
      api<SDData>("/api/special-donations"),
      api<ContactLite[]>("/api/contacts"),
      api<ListOption[]>("/api/list-options"),
    ]);
    setRecords(data.records);
    setGilyonot(data.gilyonot);
    setLatestGilyonId(data.latestGilyonId);
    setSummaries(data.contactSummaries ?? {});
    setContacts(cts);
    setOptions(opts);
    setLoading(false);
  }, []);

  const loadOptions = useCallback(async () => {
    setOptions(await api<ListOption[]>("/api/list-options"));
  }, []);

  const leregelOptions = options.filter((o) => o.listKey === "leregel").map((o) => o.value);
  const donationTypeOptions = options.filter((o) => o.listKey === "donationType").map((o) => o.value);

  useEffect(() => {
    load();
  }, [load]);

  async function remove(id: number) {
    setRecords((prev) => prev.filter((r) => r.id !== id));
    try {
      await api(`/api/special-donations/${id}`, { method: "DELETE" });
    } catch (e) {
      alert(e instanceof Error ? e.message : "שגיאה");
    }
    load();
  }

  async function toggleObligation(r: Row) {
    try {
      await api(`/api/special-donations/${r.id}/obligation`, {
        method: r.obligationId ? "DELETE" : "POST",
      });
      load();
    } catch (e) {
      alert(e instanceof Error ? e.message : "שגיאה");
    }
  }

  async function toggleInGilyon(r: Row) {
    try {
      await api(`/api/special-donations/${r.id}`, { method: "PATCH", body: { inGilyon: !r.inGilyon } });
      load();
    } catch (e) {
      alert(e instanceof Error ? e.message : "שגיאה");
    }
  }

  // Which records to print: any combination of the three groups (a row is printed if
  // it matches ANY ticked group).
  // The options open as a dropdown under the print button (fixed at its position).
  const [printFor, setPrintFor] = useState<{ id: number; name: string; rows: Row[]; top: number; left: number } | null>(null);
  const [printCats, setPrintCats] = useState<number[]>([]);
  useEffect(() => {
    if (!printFor) return;
    const close = () => setPrintFor(null);
    window.addEventListener("scroll", close, { passive: true });
    window.addEventListener("resize", close);
    return () => {
      window.removeEventListener("scroll", close);
      window.removeEventListener("resize", close);
    };
  }, [printFor]);
  const [printOpts, setPrintOpts] = useState({ entered: true, notEntered: false, noObligation: false });
  const printMatches = (rows: Row[]) =>
    rows.filter(
      (r) =>
        (printOpts.entered && r.inGilyon) ||
        (printOpts.notEntered && !r.inGilyon) ||
        (printOpts.noObligation && r.obligationId == null),
    );

  const printRows = () => groups.filter((g) => printCats.includes(g.id)).flatMap((g) => g.rows);
  const printNames = () => groups.filter((g) => printCats.includes(g.id)).map((g) => g.name).join(", ");

  // Print the chosen participants of a gilyon.
  function printGilyon(g: { name: string; rows: Row[] }) {
    const esc = (s: string) =>
      String(s).replace(/[&<>]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" }[c] as string));
    const parts = printMatches(g.rows);
    if (parts.length === 0) return alert("אין רשומות שמתאימות לבחירה.");
    const total = sumLabel(parts);
    const body = parts
      .map(
        (r) =>
          `<tr><td>${esc(fullName(r.contact))}</td><td>${esc(r.occasion ?? "")}</td><td>${esc(
            r.donationType ?? "",
          )}</td><td class="num">${formatCurrency(r.amount, r.currency)}</td></tr>`,
      )
      .join("");
    const w = window.open("", "_blank", "width=820,height=640");
    if (!w) return alert("החלון נחסם. אפשר חלונות קופצים כדי להדפיס.");
    w.document.write(`<!doctype html><html dir="rtl" lang="he"><head><meta charset="utf-8">
      <title>גיליון ${esc(g.name)}</title>
      <style>
        body{font-family:Arial,sans-serif;color:#1a1a1a;padding:28px;}
        h1{text-align:center;margin:0 0 4px;}
        .sub{text-align:center;color:#666;margin:0 0 20px;font-size:14px;}
        table{width:100%;border-collapse:collapse;}
        th,td{border:1px solid #d0d0d0;padding:8px 10px;text-align:right;font-size:14px;}
        th{background:#f2f2f2;}
        .num{white-space:nowrap;}
        tfoot td{font-weight:bold;background:#fafafa;}
        @media print{body{padding:0;}}
      </style></head><body>
      <h1>גיליון: ${esc(g.name)}</h1>
      <p class="sub">${parts.length} רשומות · סה"כ ${total}</p>
      <table>
        <thead><tr><th>שם</th><th>לרגל</th><th>סוג</th><th>סכום</th></tr></thead>
        <tbody>${body}</tbody>
        <tfoot><tr><td colspan="3">סה"כ</td><td class="num">${total}</td></tr></tfoot>
      </table>
    </body></html>`);
    w.document.close();
    w.focus();
    setTimeout(() => w.print(), 250);
  }

  // Group records by גיליון (category), ordered by the gilyonot list (latest first).
  const byCat = new Map<number, Row[]>();
  for (const r of records) {
    if (!byCat.has(r.categoryId)) byCat.set(r.categoryId, []);
    byCat.get(r.categoryId)!.push(r);
  }
  const groups = gilyonot
    .filter((g) => byCat.has(g.id))
    .map((g) => {
      const rows = byCat.get(g.id)!;
      return {
        id: g.id,
        name: g.category,
        rows,
        total: sumLabel(rows),
        inCount: rows.filter((r) => r.inGilyon).length,
      };
    });
  const shown = (filterGilyon ? groups.filter((g) => String(g.id) === filterGilyon) : groups)
    .map((g) => (onlyInGilyon ? { ...g, rows: g.rows.filter((r) => r.inGilyon) } : g))
    .filter((g) => g.rows.length > 0);
  const latestName = gilyonot.find((g) => g.id === latestGilyonId)?.category;

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-bold">תרומות מיוחדות</h1>
          <p className="text-sm text-gray-400">
            {latestName ? (
              <>
                גיליון אחרון:{" "}
                <span className="font-semibold text-brand-700">{latestName}</span> — כברירת מחדל
                רשומה חדשה משויכת אליו
              </>
            ) : (
              <>אין עדיין גליונות — צור קטגוריה עם קטגוריה ראשית &quot;גיליון&quot; בעמוד קטגוריות</>
            )}
          </p>
        </div>
        <div className="flex items-center gap-2">
          {groups.length > 0 && (
            <select
              className="input max-w-[16rem]"
              value={filterGilyon}
              onChange={(e) => setFilterGilyon(e.target.value)}
            >
              <option value="">כל הגליונות</option>
              {groups.map((g) => (
                <option key={g.id} value={g.id}>
                  {g.name}
                </option>
              ))}
            </select>
          )}
          <button className="btn-secondary whitespace-nowrap" onClick={() => setManageOpen(true)}>
            ⚙ ניהול רשימות
          </button>
          <button
            className="btn-primary whitespace-nowrap"
            disabled={gilyonot.length === 0}
            onClick={() => {
              setEditing(null);
              setPreselectGilyon(null);
              setOpen(true);
            }}
          >
            + הוספת תרומה
          </button>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-4 rounded-xl border border-gray-200 bg-gray-50/60 px-4 py-2 text-sm">
        <label className="flex items-center gap-2">
          <span className="text-gray-500">שיחות מ-</span>
          <select
            className="input max-w-[9rem] !py-1"
            value={months}
            onChange={(e) => setMonths(Number(e.target.value))}
          >
            <option value={1}>חודש אחרון</option>
            <option value={3}>3 חודשים</option>
            <option value={6}>6 חודשים</option>
            <option value={12}>12 חודשים</option>
            <option value={9999}>הכל</option>
          </select>
        </label>
        <label className="flex items-center gap-2">
          <span className="text-gray-500">הצג התחייבות מעל (₪)</span>
          <input
            type="number"
            className="input max-w-[8rem] !py-1"
            placeholder="ללא"
            value={threshold}
            onChange={(e) => setThreshold(e.target.value ? Number(e.target.value) : "")}
          />
        </label>
        <label className="flex cursor-pointer items-center gap-2">
          <input
            type="checkbox"
            className="h-4 w-4 accent-emerald-600"
            checked={onlyInGilyon}
            onChange={(e) => setOnlyInGilyon(e.target.checked)}
          />
          <span className="text-gray-600">הצג רק שנכנסו לגיליון</span>
        </label>
      </div>

      {loading ? (
        <div className="card p-8 text-center text-gray-400">טוען…</div>
      ) : groups.length === 0 ? (
        <EmptyState message="אין עדיין תרומות מיוחדות. הוסף רשומה ראשונה." />
      ) : (
        <div className="space-y-4">
          {shown.map((g) => (
            <div key={g.id} className="card overflow-hidden">
              <div className="flex flex-wrap items-center justify-between gap-2 bg-gray-50 px-4 py-3">
                <span className="font-bold text-gray-800">
                  {g.name}
                  <span className="mr-2 text-xs font-normal text-gray-400">({g.rows.length})</span>
                </span>
                <div className="flex items-center gap-3">
                  <span className="text-sm text-gray-500">
                    נכנסו: <b className="text-emerald-700">{g.inCount}</b>/{g.rows.length}
                  </span>
                  <span className="text-sm text-gray-500">
                    סך הכל: <b className="text-gray-700">{g.total}</b>
                  </span>
                  <button
                    className="btn-secondary !py-1.5 text-xs"
                    onClick={(e) => {
                      const r = e.currentTarget.getBoundingClientRect();
                      setPrintCats([g.id]);
                      setPrintFor(printFor?.name === g.name ? null : { ...g, top: r.bottom + 6, left: r.left });
                    }}
                  >
                    🖨 הדפס משתתפים
                  </button>
                </div>
              </div>
              <div className="overflow-x-auto border-t border-gray-200">
                <table className="w-full">
                  <thead className="border-b border-gray-200">
                    <tr>
                      <th className="th">איש קשר</th>
                      <th className="th">לרגל</th>
                      <th className="th">סוג</th>
                      <th className="th">סכום</th>
                      <th className="th">תאריך</th>
                      <th className="th">הערה</th>
                      <th className="th">נכנס לגיליון</th>
                      <th className="th">התחייב לשלם</th>
                      <th className="th"></th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-gray-100">
                    {g.rows.map((r) => (
                      <tr key={r.id} className="hover:bg-gray-50 [&>td]:align-top">
                        <td className="td">
                          <Link
                            href={`/contacts/${r.contactId}`}
                            className="font-medium text-brand-700 hover:underline"
                          >
                            {fullName(r.contact)} ›
                          </Link>
                          <DonorSummary
                            summary={summaries[r.contactId]}
                            months={months}
                            threshold={threshold}
                          />
                        </td>
                        <td className="td">{r.occasion ?? "—"}</td>
                        <td className="td">{r.donationType ?? "—"}</td>
                        <td className="td">{formatCurrency(r.amount, r.currency)}</td>
                        <td className="td">{formatDate(r.entryDate)}</td>
                        <td className="td text-gray-500">{r.note ?? "—"}</td>
                        <td className="td">
                          <button
                            type="button"
                            onClick={() => toggleInGilyon(r)}
                            className={`badge cursor-pointer ${
                              r.inGilyon
                                ? "bg-emerald-100 text-emerald-700"
                                : "bg-gray-100 text-gray-500 hover:bg-gray-200"
                            }`}
                            title="האם נכנס לגיליון"
                          >
                            {r.inGilyon ? "✓ נכנס" : "לא נכנס"}
                          </button>
                        </td>
                        <td className="td">
                          <label className="flex items-center gap-2" title="יצירת התחייבות לתשלום">
                            <input
                              type="checkbox"
                              checked={!!r.obligationId}
                              onChange={() => toggleObligation(r)}
                            />
                            {r.obligationId && (
                              <span className="text-xs text-green-600">✓ נוצרה התחייבות</span>
                            )}
                          </label>
                        </td>
                        <td className="td text-left">
                          <div className="flex justify-end gap-3">
                            <button
                              className="text-sm text-brand-600 hover:underline"
                              onClick={() => {
                                setEditing(r);
                                setOpen(true);
                              }}
                            >
                              עריכה
                            </button>
                            <ConfirmButton
                              className="text-sm text-red-600 hover:underline"
                              message="למחוק תרומה זו?"
                              onConfirm={() => remove(r.id)}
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
            </div>
          ))}
        </div>
      )}

      <Modal open={open} onClose={() => setOpen(false)} title={editing ? "עריכת תרומה" : "תרומה חדשה"}>
        <DonationForm
          contacts={contacts}
          gilyonot={gilyonot}
          defaultGilyonId={preselectGilyon ?? latestGilyonId}
          leregelOptions={leregelOptions}
          donationTypeOptions={donationTypeOptions}
          record={editing}
          onSaved={() => {
            setOpen(false);
            load();
          }}
          onCancel={() => setOpen(false)}
        />
      </Modal>

      {printFor && (
        <>
          <div className="fixed inset-0 z-40" onClick={() => setPrintFor(null)} />
          <div
            className="fixed z-50 w-72 rounded-xl border border-gray-200 bg-white p-4 shadow-xl"
            style={{ top: printFor.top, left: Math.max(8, Math.min(printFor.left, window.innerWidth - 296)) }}
          >
            <p className="mb-2 text-sm font-semibold text-gray-700">הדפסה — {printFor.name}</p>
            {groups.length > 1 && (
              <div className="mb-3 max-h-40 space-y-1 overflow-y-auto border-b border-gray-100 pb-2">
                <p className="text-xs font-medium text-gray-500">קטגוריות להדפסה</p>
                {groups.map((g) => (
                  <label key={g.id} className="flex cursor-pointer items-center gap-2 text-sm">
                    <input
                      type="checkbox"
                      checked={printCats.includes(g.id)}
                      onChange={(e) =>
                        setPrintCats((c) => (e.target.checked ? [...c, g.id] : c.filter((x) => x !== g.id)))
                      }
                    />
                    {g.name}
                  </label>
                ))}
              </div>
            )}
            <div className="space-y-2">
              {(
                [
                  ["entered", "נכנסו לגיליון"],
                  ["notEntered", "לא נכנסו לגיליון"],
                  ["noObligation", "לא נוצרה להם התחייבות"],
                ] as const
              ).map(([k, label]) => (
                <label key={k} className="flex cursor-pointer items-center gap-2 text-sm">
                  <input
                    type="checkbox"
                    checked={printOpts[k]}
                    onChange={(e) => setPrintOpts((o) => ({ ...o, [k]: e.target.checked }))}
                  />
                  {label}
                </label>
              ))}
            </div>
            <p className="mt-3 text-xs text-gray-500">
              יודפסו <b>{printMatches(printRows()).length}</b> מתוך {printRows().length} רשומות
            </p>
            <button
              className="btn-primary mt-3 w-full"
              disabled={printMatches(printRows()).length === 0}
              onClick={() => {
                printGilyon({ name: printNames(), rows: printRows() });
                setPrintFor(null);
              }}
            >
              🖨 הדפס
            </button>
          </div>
        </>
      )}

      <Modal open={manageOpen} onClose={() => setManageOpen(false)} title="ניהול רשימות" wide>
        <div className="grid gap-6 sm:grid-cols-2">
          <ListManager
            title="לרגל"
            listKey="leregel"
            items={options.filter((o) => o.listKey === "leregel")}
            onChanged={loadOptions}
          />
          <ListManager
            title="סוג"
            listKey="donationType"
            items={options.filter((o) => o.listKey === "donationType")}
            onChanged={loadOptions}
          />
        </div>
      </Modal>
    </div>
  );
}

function DonationForm({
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

function DonorSummary({
  summary,
  months,
  threshold,
}: {
  summary: ContactSummary | undefined;
  months: number;
  threshold: number | "";
}) {
  if (!summary) return null;
  const cutoff = months >= 9999 ? 0 : Date.now() - months * 30 * 24 * 3600 * 1000;
  const comms = summary.communications.filter((c) => new Date(c.date).getTime() >= cutoff);
  const showObligation = threshold !== "" && summary.obligationTotal > Number(threshold);

  return (
    <div className="mt-1 space-y-1 text-xs">
      <div className="flex flex-wrap items-center gap-2">
        {summary.hasHok && (
          <span className="rounded bg-brand-100 px-1.5 py-0.5 font-medium text-brand-700">
            הו״ק לגיליון
          </span>
        )}
        {showObligation && (
          <span className="text-gray-500">
            התחייבות: <b className="text-gray-700">{formatCurrency(summary.obligationTotal)}</b> · שולם:{" "}
            <b className="text-green-600">{formatCurrency(summary.paid)}</b>
          </span>
        )}
      </div>
      {comms.length > 0 && (
        <div className="max-h-24 overflow-y-auto rounded bg-gray-50 p-1.5 text-gray-600">
          <div className="mb-0.5 font-medium text-gray-400">שיחות ({comms.length})</div>
          {comms.map((c, i) => (
            <div key={i} className="truncate" title={c.note}>
              <span className="text-gray-400">{formatDate(c.date)}:</span> {c.note}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
