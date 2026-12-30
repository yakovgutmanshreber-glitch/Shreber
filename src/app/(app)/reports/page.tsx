"use client";

import { useEffect, useState, useCallback, useMemo } from "react";
import Link from "next/link";
import { api, peek } from "@/lib/client";
import { usePersistedState } from "@/lib/usePersistedState";
import { formatMoney, formatCurrency, formatDate } from "@/lib/format";
import { PAYMENT_METHOD, statusLabel } from "@/lib/constants";
import { Modal, PageHeader, EmptyState, ConfirmButton, TxStatusBadge, ObligationStatusBadge } from "@/components/ui";
import { ObligationDetailModal } from "@/components/ObligationDetailModal";
import type { ObligationData, SavedCard } from "@/components/ObligationForm";
import { TransactionForm, type TransactionData } from "@/components/TransactionForm";

interface Row {
  id: number;
  contactId: number | null;
  name: string;
  category: string | null;
  remaining: number;
  currency: number;
  comment: string | null;
  handled: boolean;
}
type ObligationDetail = ObligationData & {
  id: number;
  category?: { category: string } | null;
  transactions: TransactionData[];
};

function DebtsReport() {
  const [rows, setRows] = useState<Row[]>(() => peek<Row[]>("/api/reports/outstanding") ?? []);
  const [loading, setLoading] = useState(() => peek("/api/reports/outstanding") === undefined);
  const [payRow, setPayRow] = useState<Row | null>(null);
  const [payCards, setPayCards] = useState<SavedCard[]>([]);
  const [detail, setDetail] = useState<ObligationDetail | null>(null);

  const load = useCallback(async () => {
    setRows(await api<Row[]>("/api/reports/outstanding"));
    setLoading(false);
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const openEdit = useCallback(async (id: number) => {
    const data = await api<ObligationDetail>(`/api/obligations/${id}`);
    setDetail({ ...data, transactions: data.transactions ?? [] });
  }, []);

  const openPay = useCallback(async (row: Row) => {
    let cards: SavedCard[] = [];
    if (row.contactId) {
      try {
        const c = await api<{ creditCards?: SavedCard[] }>(`/api/contacts/${row.contactId}`);
        cards = c.creditCards ?? [];
      } catch {
        /* no cards */
      }
    }
    setPayCards(cards);
    setPayRow(row);
  }, []);

  async function remove(id: number) {
    await api(`/api/obligations/${id}`, { method: "DELETE" });
    load();
  }

  const total = rows.reduce((s, r) => s + Number(r.remaining), 0);

  return (
    <div>

      <div className="mb-4 grid grid-cols-1 gap-4 sm:grid-cols-2">
        <div className="card p-5">
          <div className="text-sm text-gray-500">מספר חובות פתוחים</div>
          <div className="mt-1 text-2xl font-bold text-gray-800">{rows.length}</div>
        </div>
        <div className="card p-5">
          <div className="text-sm text-gray-500">סה״כ נשאר לתשלום</div>
          <div className="mt-1 text-2xl font-bold text-amber-600">{formatCurrency(total)}</div>
        </div>
      </div>

      {loading ? (
        <div className="card p-8 text-center text-gray-400">טוען…</div>
      ) : rows.length === 0 ? (
        <EmptyState message="אין חובות פתוחים 🎉" />
      ) : (
        <div className="card overflow-x-auto">
          <table className="w-full">
            <thead className="border-b border-gray-200 bg-gray-50">
              <tr>
                <th className="th">שם</th>
                <th className="th">קטגוריה</th>
                <th className="th">סכום</th>
                <th className="th">הערה</th>
                <th className="th"></th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-100">
              {rows.map((r) => (
                <tr key={r.id} className="align-top hover:bg-gray-50">
                  <td className="td font-medium">
                    <div className="flex items-center gap-2">
                      {r.contactId ? (
                        <Link href={`/contacts/${r.contactId}`} className="text-brand-600 hover:underline">
                          {r.name}
                        </Link>
                      ) : (
                        r.name
                      )}
                      {r.handled && (
                        <span className="badge bg-green-100 text-green-700">✓ טופל</span>
                      )}
                    </div>
                  </td>
                  <td className="td text-gray-500">{r.category ?? "—"}</td>
                  <td className="td font-semibold text-amber-600">
                    {formatMoney(r.remaining, r.currency)}
                  </td>
                  <td className="td max-w-[24rem] whitespace-pre-wrap text-gray-600">
                    {r.comment ?? "—"}
                  </td>
                  <td className="td text-left">
                    <div className="flex justify-end gap-3">
                      <button
                        className="text-sm font-medium text-green-600 hover:underline"
                        onClick={() => openPay(r)}
                      >
                        💰 שלם
                      </button>
                      <button
                        className="text-sm text-brand-600 hover:underline"
                        onClick={() => openEdit(r.id)}
                      >
                        עריכה
                      </button>
                      <ConfirmButton
                        className="text-sm text-red-600 hover:underline"
                        message={`למחוק את החוב של ${r.name}?`}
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
      )}

      {/* Pay — full transaction form (credit card / cash / bank / check) */}
      <Modal open={!!payRow} onClose={() => setPayRow(null)} title={`רישום תשלום · ${payRow?.name ?? ""}`} wide>
        {payRow && (
          <TransactionForm
            transaction={{ amount: payRow.remaining, currency: payRow.currency }}
            fixedObligationId={payRow.id}
            fixedContactId={payRow.contactId}
            fixedKind="income"
            contactCards={payCards}
            onSaved={() => {
              setPayRow(null);
              load();
            }}
            onCancel={() => setPayRow(null)}
          />
        )}
      </Modal>

      {/* Full edit + transactions */}
      <Modal
        open={!!detail}
        onClose={() => setDetail(null)}
        title={`התחייבות · ${detail?.category?.category ?? ""}`}
        wide
      >
        {detail && (
          <ObligationDetailModal
            obligation={detail}
            transactions={detail.transactions}
            contactId={detail.contactId ?? null}
            onChanged={() => {
              openEdit(detail.id);
              load();
            }}
            onClose={() => {
              setDetail(null);
              load();
            }}
          />
        )}
      </Modal>
    </div>
  );
}


// --- Reports hub -----------------------------------------------------------
// ---------------------------------------------------------------------------
// Report: obligations with NO category — quick-assign a category inline.
// ---------------------------------------------------------------------------
interface UncatObl {
  id: number;
  recurringAmount: number;
  currency: number;
  amountIls: number | null;
  numPayments: number;
  paymentMethod: string;
  status: string;
  kesherObligationReference: string | null;
  contact: { id: number; firstName: string; lastName: string | null } | null;
}
interface CatRow {
  id: number;
  mainCategory: string;
  category: string;
}

function UncategorizedReport() {
  const [rows, setRows] = useState<UncatObl[]>([]);
  const [cats, setCats] = useState<CatRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState<number | null>(null);

  const load = useCallback(async () => {
    setRows(await api<UncatObl[]>("/api/obligations?uncategorized=true"));
    setLoading(false);
  }, []);
  useEffect(() => {
    load();
    api<CatRow[]>("/api/categories").then(setCats).catch(() => {});
  }, [load]);

  async function assign(id: number, categoryId: number) {
    setSaving(id);
    try {
      await api(`/api/obligations/${id}`, { method: "PATCH", body: { categoryId } });
      await load();
    } finally {
      setSaving(null);
    }
  }

  if (loading) return <div className="card p-8 text-center text-slate-400">טוען…</div>;
  if (rows.length === 0) return <EmptyState message="כל ההתחייבויות משויכות לקטגוריה 🎉" />;

  return (
    <div>
      <p className="mb-3 text-sm text-slate-500">{rows.length} התחייבויות ללא קטגוריה</p>
      <div className="card overflow-x-auto">
        <table className="w-full">
          <thead className="border-b border-slate-200 bg-slate-50/60">
            <tr>
              <th className="th">איש קשר</th>
              <th className="th">אסמכתא</th>
              <th className="th">סכום</th>
              <th className="th">תשלומים</th>
              <th className="th">אמצעי</th>
              <th className="th">סטטוס</th>
              <th className="th">שיוך קטגוריה</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {rows.map((o) => (
              <tr key={o.id} className="hover:bg-slate-50">
                <td className="td">
                  {o.contact ? (
                    <Link href={`/contacts/${o.contact.id}`} className="text-brand-600 hover:underline">
                      {o.contact.firstName}
                      {o.contact.lastName ? " " + o.contact.lastName : ""}
                    </Link>
                  ) : (
                    <span className="text-slate-400">— עצמאי —</span>
                  )}
                </td>
                <td className="td num text-slate-500">{o.kesherObligationReference ?? "ידני"}</td>
                <td className="td num font-medium">{formatMoney(o.recurringAmount, o.currency, o.amountIls)}</td>
                <td className="td num text-slate-500">{o.numPayments === 9999 ? "ללא הגבלה" : o.numPayments}</td>
                <td className="td text-slate-500">{statusLabel(PAYMENT_METHOD, o.paymentMethod)}</td>
                <td className="td">
                  <ObligationStatusBadge status={o.status} />
                </td>
                <td className="td">
                  <select
                    className="input max-w-[16rem] !py-1.5 text-xs"
                    defaultValue=""
                    disabled={saving === o.id}
                    onChange={(e) => e.target.value && assign(o.id, Number(e.target.value))}
                  >
                    <option value="">{saving === o.id ? "שומר…" : "— בחר קטגוריה —"}</option>
                    {cats.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.mainCategory} › {c.category}
                      </option>
                    ))}
                  </select>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

type ReportKey = "debts" | "obligations" | "transactions" | "categories" | "unlinked" | "uncategorized";

const REPORTS: {
  key: ReportKey;
  title: string;
  subtitle: string;
  tint: string;
  icon: React.ReactNode;
}[] = [
  {
    key: "debts",
    title: "חובות פתוחים",
    subtitle: "כל מה שנשאר לתשלום — עם אפשרות לרשום תשלום, לערוך או למחוק",
    tint: "bg-rose-50 text-rose-600",
    icon: (
      <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
        <rect x="2" y="5" width="20" height="14" rx="2" />
        <path d="M2 10h20" />
        <path d="M6 15h4" />
      </svg>
    ),
  },
  {
    key: "obligations",
    title: "התחייבויות",
    subtitle: "כל ההתחייבויות לפי טווח תאריכים, קטגוריה וסטטוס — עם סיכום",
    tint: "bg-sky-50 text-sky-600",
    icon: (
      <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
        <path d="M6 3h9l4 4v14H6z" />
        <path d="M9 12h7M9 16h7" />
      </svg>
    ),
  },
  {
    key: "transactions",
    title: "עסקאות",
    subtitle: "כל התנועות לפי טווח תאריכים — מחולקות לעבר בהצלחה ולא עבר",
    tint: "bg-brand-50 text-brand-600",
    icon: (
      <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
        <path d="M3 3v18h18" />
        <path d="M7 14l3-3 3 3 5-6" />
      </svg>
    ),
  },
  {
    key: "categories",
    title: "הכנסות מול הוצאות לפי קטגוריה",
    subtitle: "לכל קטגוריה — סך ההכנסות מול ההוצאות בטווח תאריכים, עם הדפסה / שמירה כ-PDF",
    tint: "bg-emerald-50 text-emerald-600",
    icon: (
      <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
        <path d="M3 3v18h18" />
        <rect x="7" y="10" width="3" height="7" />
        <rect x="14" y="6" width="3" height="11" />
      </svg>
    ),
  },
  {
    key: "uncategorized",
    title: "התחייבויות ללא קטגוריה",
    subtitle: "כל ההתחייבויות שלא שויכו לקטגוריה — לשיוך מהיר",
    tint: "bg-violet-50 text-violet-600",
    icon: (
      <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
        <path d="M20.59 13.41 13.42 20.6a2 2 0 0 1-2.83 0L3 13V4a1 1 0 0 1 1-1h9l7.59 7.59a2 2 0 0 1 0 2.82Z" />
        <path d="M7.5 7.5h.01" />
      </svg>
    ),
  },
  {
    key: "unlinked",
    title: "רשומות ללא שיוך",
    subtitle: "התחייבויות ועסקאות שהתקבלו מקשר ולא זוהה להן איש קשר לפי טלפון",
    tint: "bg-amber-50 text-amber-600",
    icon: (
      <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
        <path d="M9 17H7a5 5 0 0 1 0-10h2" />
        <path d="M15 7h2a5 5 0 0 1 4.5 7" />
        <path d="M8 12h4" />
        <path d="M18 22l4-4M22 22l-4-4" />
      </svg>
    ),
  },
];

export default function ReportsPage() {
  const [active, setActive] = usePersistedState<ReportKey | null>("reports:active", null);
  const current = REPORTS.find((r) => r.key === active);

  if (active && current) {
    return (
      <div>
        <button
          onClick={() => setActive(null)}
          className="mb-3 inline-flex items-center gap-1 text-sm font-medium text-brand-600 hover:underline"
        >
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <path d="M9 6l6 6-6 6" />
          </svg>
          חזרה לדוחות
        </button>
        <PageHeader title={current.title} subtitle={current.subtitle} />
        {active === "debts" ? (
          <DebtsReport />
        ) : active === "obligations" ? (
          <ObligationsReport />
        ) : active === "transactions" ? (
          <TransactionsReport />
        ) : active === "categories" ? (
          <CategoriesReport />
        ) : active === "uncategorized" ? (
          <UncategorizedReport />
        ) : (
          <UnlinkedReport />
        )}
      </div>
    );
  }

  return (
    <div>
      <PageHeader title="דוחות" subtitle="בחר דוח לצפייה" />
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        {REPORTS.map((r) => (
          <button
            key={r.key}
            onClick={() => setActive(r.key)}
            className="card group flex items-center gap-4 p-5 text-right transition-all hover:-translate-y-0.5 hover:shadow-lift"
          >
            <span className={`flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl ${r.tint}`}>
              {r.icon}
            </span>
            <span className="min-w-0 flex-1">
              <span className="block font-extrabold tracking-tight text-slate-800">{r.title}</span>
              <span className="mt-0.5 block text-sm text-slate-500">{r.subtitle}</span>
            </span>
            <span className="text-slate-300 transition-colors group-hover:text-brand-500">
              <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <path d="M15 6l-6 6 6 6" />
              </svg>
            </span>
          </button>
        ))}
      </div>
    </div>
  );
}

// --- Obligations report ----------------------------------------------------
interface OblRow {
  id: number;
  kind: string;
  startDate: string;
  createdAt: string;
  chargeType: string;
  recurringAmount: number | string;
  currency: number;
  amountIls: number | string | null;
  status: string;
  payerName?: string | null;
  contact?: { firstName: string; lastName: string | null } | null;
  category?: { category: string } | null;
}
const CHARGE_TYPE_LABEL: Record<string, string> = { onetime: "חד פעמי", installments: "תשלומים", recurring: "הוראת קבע" };

function ObligationsReport() {
  const [from, setFrom] = usePersistedState("reports:obl:from", yearsAgoISO(3));
  const [to, setTo] = usePersistedState("reports:obl:to", todayISO());
  const [kind, setKind] = usePersistedState<"all" | "income" | "expense">("reports:obl:kind", "all");
  const [catList, setCatList] = usePersistedState<string[]>("reports:obl:cats", []);
  const cats = useMemo(() => new Set(catList), [catList]);
  const [rows, setRows] = useState<OblRow[]>(() => peek<OblRow[]>("/api/obligations") ?? []);
  const [catNames, setCatNames] = useState<string[]>([]);
  const [loading, setLoading] = useState(() => !peek("/api/obligations"));

  useEffect(() => {
    api<OblRow[]>("/api/obligations")
      .then(setRows)
      .finally(() => setLoading(false));
    api<{ category: string }[]>("/api/categories")
      .then((l) => setCatNames(l.map((c) => c.category)))
      .catch(() => {});
  }, []);

  const inRange = rows.filter((r) => {
    const d = (r.startDate ?? r.createdAt).slice(0, 10);
    return d >= from && d <= to && (kind === "all" || r.kind === kind);
  });
  const present = new Set(inRange.map((r) => r.category?.category).filter((c): c is string => !!c));
  const allCats = [...new Set([...catNames, ...present])].sort((a, b) => a.localeCompare(b, "he"));
  const filtered = cats.size ? inRange.filter((r) => r.category && cats.has(r.category.category)) : inRange;
  const ils = (r: OblRow) => Number(r.amountIls ?? (r.currency === 1 ? r.recurringAmount : 0)) || 0;
  const total = filtered.filter((r) => r.status !== "cancelled").reduce((a, r) => a + ils(r), 0);
  const toggle = (c: string) => {
    const n = new Set(cats);
    if (n.has(c)) n.delete(c);
    else n.add(c);
    setCatList([...n]);
  };
  const chip = (on: boolean) =>
    `rounded-lg border px-3 py-1.5 text-sm font-medium transition-colors ${
      on ? "border-brand-500 bg-brand-50 text-brand-700" : "border-slate-200 bg-white text-slate-500 hover:border-slate-300"
    }`;

  return (
    <div className="space-y-4">
      <div className="card flex flex-wrap items-end gap-4 p-4">
        <div>
          <label className="label">מתאריך</label>
          <input type="date" className="input !w-auto" value={from} onChange={(e) => setFrom(e.target.value)} />
        </div>
        <div>
          <label className="label">עד תאריך</label>
          <input type="date" className="input !w-auto" value={to} onChange={(e) => setTo(e.target.value)} />
        </div>
        <div>
          <label className="label">סוג</label>
          <select className="input !w-auto" value={kind} onChange={(e) => setKind(e.target.value as "all" | "income" | "expense")}>
            <option value="all">הכל</option>
            <option value="income">הכנסות</option>
            <option value="expense">הוצאות</option>
          </select>
        </div>
        <div className="ms-auto text-sm text-slate-500">
          {filtered.length} התחייבויות · סה״כ (בלי מבוטלות) <b className="num text-slate-800">{formatCurrency(total)}</b>
        </div>
      </div>
      {allCats.length > 0 && (
        <div>
          <div className="mb-1.5 text-xs font-semibold text-slate-400">סינון לפי קטגוריה (אפשר לבחור כמה)</div>
          <div className="flex flex-wrap gap-2">
            <button type="button" onClick={() => setCatList([])} className={chip(cats.size === 0)}>
              הכל
            </button>
            {allCats.map((c) => (
              <button key={c} type="button" onClick={() => toggle(c)} className={chip(cats.has(c))}>
                {c}
                {!present.has(c) && " (0)"}
              </button>
            ))}
          </div>
        </div>
      )}
      {loading ? (
        <div className="card p-6 text-sm text-slate-400">טוען…</div>
      ) : filtered.length === 0 ? (
        <EmptyState message="אין התחייבויות בטווח" />
      ) : (
        <div className="card overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr>
                <th className="th">תאריך</th>
                <th className="th">שם</th>
                <th className="th">קטגוריה</th>
                <th className="th">סוג</th>
                <th className="th">סכום</th>
                <th className="th">סטטוס</th>
              </tr>
            </thead>
            <tbody>
              {filtered.map((r) => {
                const name = r.contact ? [r.contact.firstName, r.contact.lastName].filter(Boolean).join(" ") : (r.payerName ?? "ללא שם");
                return (
                  <tr key={r.id} className="tr">
                    <td className="td num">{formatDate(r.startDate ?? r.createdAt)}</td>
                    <td className="td">{name}</td>
                    <td className="td text-slate-500">{r.category?.category ?? "—"}</td>
                    <td className="td text-slate-500">
                      {r.kind === "expense" ? "הוצאה · " : ""}
                      {CHARGE_TYPE_LABEL[r.chargeType] ?? r.chargeType}
                    </td>
                    <td className="td num">{formatCurrency(Number(r.recurringAmount), r.currency)}</td>
                    <td className="td">
                      <ObligationStatusBadge status={r.status} />
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

// --- Transactions report ---------------------------------------------------
interface TxRow {
  id: number;
  date: string;
  contactId: number | null;
  name: string;
  category: string | null;
  amount: number;
  currency: number;
  amountIls: number | null;
  source: string;
  statusCode: number | null;
  statusText: string | null;
  passed: boolean;
}

function firstOfMonth() {
  const d = new Date();
  return new Date(d.getFullYear(), d.getMonth(), 1).toISOString().slice(0, 10);
}

function TransactionsReport() {
  const [from, setFrom] = usePersistedState("reports:tx:from", firstOfMonth());
  const [to, setTo] = usePersistedState("reports:tx:to", new Date().toISOString().slice(0, 10));
  const [view, setView] = usePersistedState<"passed" | "other">("reports:tx:view", "passed");
  const [catList, setCatList] = usePersistedState<string[]>("reports:tx:cats", []); // empty = all categories
  const cats = useMemo(() => new Set(catList), [catList]);
  const setCats = (next: Set<string>) => setCatList([...next]);
  const [rows, setRows] = useState<TxRow[]>([]);
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    const params = new URLSearchParams();
    if (from) params.set("from", from);
    if (to) params.set("to", to);
    setRows(await api<TxRow[]>(`/api/reports/transactions?${params.toString()}`));
    setLoading(false);
  }, [from, to]);

  useEffect(() => {
    load();
  }, [load]);

  // Distinct categories present in the loaded range (for the filter chips).
  // Every category in the system (so an old/unused one is still selectable), plus any name found in the rows.
  const [catNames, setCatNames] = useState<string[]>([]);
  useEffect(() => {
    api<{ category: string }[]>("/api/categories")
      .then((l) => setCatNames(l.map((c) => c.category)))
      .catch(() => {});
  }, []);
  const inRange = new Set(rows.map((r) => r.category).filter((c): c is string => !!c));
  const allCats = [...new Set([...catNames, ...inRange])].sort((a, b) => a.localeCompare(b, "he"));
  const filtered = cats.size ? rows.filter((r) => r.category != null && cats.has(r.category)) : rows;
  const passed = filtered.filter((r) => r.passed);
  const failed = filtered.filter((r) => !r.passed);
  const sum = (list: TxRow[]) =>
    list.reduce((s, t) => s + Number(t.amountIls ?? t.amount), 0);
  const shown = view === "passed" ? passed : failed;
  const toggleCat = (c: string) =>
    setCatList((prev) => {
      const n = new Set(prev);
      if (n.has(c)) n.delete(c);
      else n.add(c);
      return [...n];
    });
  const chipCls = (active: boolean) =>
    `rounded-lg border px-3 py-1.5 text-sm font-medium transition-colors ${
      active
        ? "border-brand-500 bg-brand-50 text-brand-700"
        : "border-slate-200 bg-white text-slate-500 hover:border-slate-300"
    }`;

  // Download ONLY the open tab (עבר בהצלחה / הכל אחר), respecting the category filter.
  async function exportExcel() {
    if (shown.length === 0) return;
    const XLSX = await import("xlsx");
    const data = shown.map((t) => ({
      "תאריך": formatDate(t.date),
      "שם": t.name,
      "קטגוריה": t.category ?? "",
      "סכום": Number(t.amount),
      "סכום (₪)": Number(t.amountIls ?? t.amount),
      "מקור": t.source === "api" ? "קשר" : "ידני",
      "סטטוס": t.passed ? "עבר בהצלחה" : t.statusText ?? "לא עבר",
    }));
    const ws = XLSX.utils.json_to_sheet(data);
    ws["!cols"] = [{ wch: 12 }, { wch: 20 }, { wch: 18 }, { wch: 12 }, { wch: 12 }, { wch: 8 }, { wch: 14 }];
    const wb = XLSX.utils.book_new();
    wb.Workbook = { Views: [{ RTL: true }] };
    XLSX.utils.book_append_sheet(wb, ws, "עסקאות");
    const catTag = cats.size === 1 ? `-${[...cats][0]}` : cats.size > 1 ? `-${cats.size}-קטגוריות` : "";
    const viewTag = view === "passed" ? "עבר" : "לא-עבר";
    XLSX.writeFile(wb, `עסקאות-${viewTag}${catTag}-${from}-${to}.xlsx`);
  }

  return (
    <div>
      {/* Date filters */}
      <div className="mb-4 flex flex-wrap items-end gap-3">
        <div>
          <label className="label">מתאריך</label>
          <input type="date" className="input" value={from} onChange={(e) => setFrom(e.target.value)} />
        </div>
        <div>
          <label className="label">עד תאריך</label>
          <input type="date" className="input" value={to} onChange={(e) => setTo(e.target.value)} />
        </div>
        <button
          type="button"
          className="btn-secondary"
          onClick={exportExcel}
          disabled={shown.length === 0}
        >
          ⬇️ הורד אקסל ({view === "passed" ? "עבר" : "אחר"})
        </button>
      </div>

      {/* Category filter — multi-select chips (none selected = all) */}
      {allCats.length > 0 && (
        <div className="mb-4">
          <div className="mb-1.5 text-xs font-semibold text-slate-400">סינון לפי קטגוריה (אפשר לבחור כמה)</div>
          <div className="flex flex-wrap gap-2">
            <button type="button" onClick={() => setCats(new Set())} className={chipCls(cats.size === 0)}>
              הכל
            </button>
            {allCats.map((c) => (
              <button
                key={c}
                type="button"
                onClick={() => toggleCat(c)}
                className={chipCls(cats.has(c))}
                title={inRange.has(c) ? undefined : "אין תנועות בקטגוריה זו בטווח התאריכים שנבחר"}
              >
                {c}{!inRange.has(c) && " (0)"}
              </button>
            ))}
          </div>
        </div>
      )}

      {/* Summary */}
      <div className="mb-5 grid grid-cols-1 gap-4 sm:grid-cols-3">
        <div className="card relative overflow-hidden p-5">
          <div className="absolute inset-x-0 top-0 h-1 bg-gradient-to-l from-brand-400 to-brand-600" />
          <div className="text-xs font-semibold uppercase tracking-wider text-slate-400">סה״כ עסקאות</div>
          <div className="num mt-2 text-2xl font-extrabold text-slate-800">{formatCurrency(sum(filtered))}</div>
          <div className="num mt-0.5 text-xs text-slate-400">{filtered.length} תנועות</div>
        </div>
        <div className="card relative overflow-hidden p-5">
          <div className="absolute inset-x-0 top-0 h-1 bg-gradient-to-l from-emerald-400 to-emerald-600" />
          <div className="text-xs font-semibold uppercase tracking-wider text-slate-400">עבר בהצלחה</div>
          <div className="num mt-2 text-2xl font-extrabold text-emerald-600">{formatCurrency(sum(passed))}</div>
          <div className="num mt-0.5 text-xs text-slate-400">{passed.length} תנועות</div>
        </div>
        <div className="card relative overflow-hidden p-5">
          <div className="absolute inset-x-0 top-0 h-1 bg-gradient-to-l from-rose-400 to-rose-600" />
          <div className="text-xs font-semibold uppercase tracking-wider text-slate-400">הכל אחר</div>
          <div className="num mt-2 text-2xl font-extrabold text-rose-600">{formatCurrency(sum(failed))}</div>
          <div className="num mt-0.5 text-xs text-slate-400">{failed.length} תנועות</div>
        </div>
      </div>

      {/* Two tabs: passed vs everything else */}
      <div className="mb-4 inline-flex rounded-xl border border-slate-200 bg-slate-50 p-1">
        <button
          onClick={() => setView("passed")}
          className={`rounded-lg px-4 py-1.5 text-sm font-semibold transition-colors ${
            view === "passed" ? "bg-white text-emerald-600 shadow-soft" : "text-slate-500 hover:text-slate-700"
          }`}
        >
          עבר בהצלחה ({passed.length})
        </button>
        <button
          onClick={() => setView("other")}
          className={`rounded-lg px-4 py-1.5 text-sm font-semibold transition-colors ${
            view === "other" ? "bg-white text-rose-600 shadow-soft" : "text-slate-500 hover:text-slate-700"
          }`}
        >
          הכל אחר ({failed.length})
        </button>
      </div>

      {loading ? (
        <div className="card p-8 text-center text-slate-400">טוען…</div>
      ) : shown.length === 0 ? (
        <EmptyState message="אין עסקאות בטווח זה" />
      ) : (
        <div className="card overflow-x-auto">
          <table className="w-full">
            <thead className="border-b border-slate-200 bg-slate-50/60">
              <tr>
                <th className="th">תאריך</th>
                <th className="th">שם</th>
                <th className="th">קטגוריה</th>
                <th className="th">סכום</th>
                <th className="th">מקור</th>
                <th className="th">סטטוס</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {shown.map((t) => (
                <tr key={t.id} className="hover:bg-slate-50">
                  <td className="td num">{formatDate(t.date)}</td>
                  <td className="td font-medium">
                    {t.contactId ? (
                      <Link href={`/contacts/${t.contactId}`} className="text-brand-600 hover:underline">
                        {t.name}
                      </Link>
                    ) : (
                      t.name
                    )}
                  </td>
                  <td className="td text-slate-500">{t.category ?? "—"}</td>
                  <td className="td num font-semibold">{formatMoney(t.amount, t.currency, t.amountIls)}</td>
                  <td className="td text-slate-500">{t.source === "api" ? "קשר" : "ידני"}</td>
                  <td className="td">
                    {t.passed ? (
                      <span className="badge bg-emerald-50 text-emerald-600">עבר בהצלחה</span>
                    ) : (
                      <span className="badge bg-rose-50 text-rose-600">{t.statusText ?? "לא עבר"}</span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

// --- Unlinked records report ----------------------------------------------
interface UnlinkedObl {
  id: number;
  reference: string | null;
  category: string | null;
  amount: number;
  currency: number;
  status: string;
  transactions: number;
  startDate: string;
  payerName: string | null;
  payerPhone: string | null;
  projectName: string | null;
}
interface UnlinkedTx {
  id: number;
  numTransaction: string | null;
  reference: string | null;
  amount: number;
  currency: number;
  amountIls: number | null;
  date: string;
  statusCode: number | null;
  statusText: string | null;
  chargeOptionType: string | null;
  cardLast4: string | null;
  cardExpiry: string | null;
  authNum: string | null;
  receiptDocNumber: string | null;
  comment: string | null;
  payerName: string | null;
  payerPhone: string | null;
  projectName: string | null;
}
interface CategoryRow {
  id: number;
  mainCategory: string;
  category: string;
}
interface ContactHit {
  id: number;
  firstName: string;
  lastName: string | null;
  phone: string | null;
}

function UnlinkedReport() {
  const [data, setData] = useState<{ obligations: UnlinkedObl[]; transactions: UnlinkedTx[] } | null>(null);
  const [loading, setLoading] = useState(true);
  const [pick, setPick] = useState<{ obligationId?: number; transactionId?: number; label: string } | null>(null);
  const [assignCat, setAssignCat] = useState<string>(""); // optional category when linking a contact
  // Send-to-income (no customer) state.
  const [incomeTx, setIncomeTx] = useState<UnlinkedTx | null>(null);
  const [categories, setCategories] = useState<CategoryRow[]>([]);
  const [incomeCat, setIncomeCat] = useState<string>("");
  const [incomeBusy, setIncomeBusy] = useState(false);

  const load = useCallback(async () => {
    setData(await api("/api/reports/unlinked"));
    setLoading(false);
  }, []);
  useEffect(() => {
    load();
    api<CategoryRow[]>("/api/categories").then(setCategories).catch(() => {});
  }, [load]);

  async function assign(contactId: number) {
    if (!pick) return;
    await api("/api/reports/unlinked", {
      method: "POST",
      body: {
        obligationId: pick.obligationId,
        transactionId: pick.transactionId,
        contactId,
        categoryId: assignCat ? Number(assignCat) : undefined,
      },
    });
    setPick(null);
    setAssignCat("");
    load();
  }

  async function obligationToIncome(id: number) {
    await api("/api/reports/unlinked", { method: "POST", body: { obligationId: id, toIncome: true } });
    load();
  }

  async function sendToIncome() {
    if (!incomeTx || !incomeCat) return;
    setIncomeBusy(true);
    try {
      await api("/api/reports/unlinked", {
        method: "POST",
        body: { transactionId: incomeTx.id, categoryId: Number(incomeCat) },
      });
      setIncomeTx(null);
      setIncomeCat("");
      load();
    } finally {
      setIncomeBusy(false);
    }
  }

  if (loading) return <div className="card p-8 text-center text-slate-400">טוען…</div>;
  const obls = data?.obligations ?? [];
  const txs = data?.transactions ?? [];
  if (obls.length === 0 && txs.length === 0)
    return <EmptyState message="הכול משויך — אין רשומות ללא איש קשר 🎉" />;

  return (
    <div className="space-y-6">
      {obls.length > 0 && (
        <div>
          <h3 className="mb-2 text-sm font-semibold text-slate-500">התחייבויות ללא שיוך ({obls.length})</h3>
          <div className="card overflow-x-auto">
            <table className="w-full">
              <thead className="border-b border-slate-200 bg-slate-50/60">
                <tr>
                  <th className="th">אסמכתא</th>
                  <th className="th">שם</th>
                  <th className="th">טלפון</th>
                  <th className="th">פרויקט</th>
                  <th className="th">קטגוריה</th>
                  <th className="th">סכום</th>
                  <th className="th">עסקאות</th>
                  <th className="th"></th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {obls.map((o) => (
                  <tr key={o.id} className="hover:bg-slate-50">
                    <td className="td num font-medium">{o.reference}</td>
                    <td className="td">{o.payerName ?? "—"}</td>
                    <td className="td num text-slate-500" dir="ltr">{o.payerPhone ?? "—"}</td>
                    <td className="td text-slate-500">{o.projectName ?? "—"}</td>
                    <td className="td text-slate-500">{o.category ?? "—"}</td>
                    <td className="td num">{formatMoney(o.amount, o.currency)}</td>
                    <td className="td num">{o.transactions}</td>
                    <td className="td text-left">
                      <div className="flex flex-col items-end gap-1">
                        <button
                          className="text-xs font-medium text-emerald-600 hover:underline"
                          onClick={() => obligationToIncome(o.id)}
                        >
                          → העבר להכנסות
                        </button>
                        <button
                          className="text-xs text-brand-600 hover:underline"
                          onClick={() => setPick({ obligationId: o.id, label: `אסמכתא ${o.reference}` })}
                        >
                          שייך לאיש קשר
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {txs.length > 0 && (
        <div>
          <h3 className="mb-2 text-sm font-semibold text-slate-500">עסקאות ללא שיוך ({txs.length})</h3>
          <div className="card overflow-x-auto">
            <table className="w-full">
              <thead className="border-b border-slate-200 bg-slate-50/60">
                <tr>
                  <th className="th">תאריך</th>
                  <th className="th">מס׳ עסקה</th>
                  <th className="th">אסמכתא</th>
                  <th className="th">שם</th>
                  <th className="th">טלפון</th>
                  <th className="th">פרויקט</th>
                  <th className="th">סכום</th>
                  <th className="th">אמצעי</th>
                  <th className="th">כרטיס</th>
                  <th className="th">אישור</th>
                  <th className="th">סטטוס</th>
                  <th className="th">הערה</th>
                  <th className="th"></th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {txs.map((t) => (
                  <tr key={t.id} className="align-top hover:bg-slate-50">
                    <td className="td num whitespace-nowrap">{formatDate(t.date)}</td>
                    <td className="td num text-slate-500">{t.numTransaction ?? "—"}</td>
                    <td className="td num text-slate-500">{t.reference ?? "—"}</td>
                    <td className="td whitespace-nowrap">{t.payerName ?? "—"}</td>
                    <td className="td num text-slate-500" dir="ltr">{t.payerPhone ?? "—"}</td>
                    <td className="td text-slate-500">{t.projectName ?? "—"}</td>
                    <td className="td num font-medium">{formatMoney(t.amount, t.currency, t.amountIls)}</td>
                    <td className="td text-slate-500">
                      {t.chargeOptionType ? statusLabel(PAYMENT_METHOD, t.chargeOptionType) : "—"}
                    </td>
                    <td className="td num text-slate-500" dir="ltr">
                      {t.cardLast4 ? `•••• ${t.cardLast4}${t.cardExpiry ? ` (${t.cardExpiry})` : ""}` : "—"}
                    </td>
                    <td className="td num text-slate-500">{t.authNum ?? "—"}</td>
                    <td className="td">
                      <TxStatusBadge code={t.statusCode} text={t.statusText} />
                    </td>
                    <td className="td max-w-[16rem] whitespace-pre-wrap text-slate-500">{t.comment ?? "—"}</td>
                    <td className="td text-left">
                      <div className="flex flex-col items-end gap-1">
                        <button
                          className="text-xs font-medium text-emerald-600 hover:underline"
                          onClick={() => setIncomeTx(t)}
                        >
                          → רשום בהכנסות
                        </button>
                        <button
                          className="text-xs text-brand-600 hover:underline"
                          onClick={() => setPick({ transactionId: t.id, label: `עסקה ${t.numTransaction ?? t.id}` })}
                        >
                          שייך לאיש קשר
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      <Modal open={!!pick} onClose={() => { setPick(null); setAssignCat(""); }} title={`שיוך ${pick?.label ?? ""} לאיש קשר`}>
        <div className="mb-4">
          <label className="label">קטגוריה (אופציונלי)</label>
          <select className="input" value={assignCat} onChange={(e) => setAssignCat(e.target.value)}>
            <option value="">— ללא קטגוריה —</option>
            {categories.map((c) => (
              <option key={c.id} value={c.id}>
                {c.mainCategory} › {c.category}
              </option>
            ))}
          </select>
          <p className="mt-1 text-xs text-slate-400">
            {pick?.transactionId
              ? "תיווצר התחייבות לאיש הקשר תחת הקטגוריה, והעסקה תשויך אליה."
              : "תשויך להתחייבות יחד עם איש הקשר."}
          </p>
        </div>
        <ContactPicker onPick={assign} />
      </Modal>

      {/* Send transaction to הכנסות (no customer) */}
      <Modal open={!!incomeTx} onClose={() => setIncomeTx(null)} title="רישום העסקה בהכנסות (ללא איש קשר)">
        {incomeTx && (
          <div className="space-y-4">
            <p className="text-sm text-slate-500">
              העסקה על סך <b>{formatMoney(incomeTx.amount, incomeTx.currency, incomeTx.amountIls)}</b> תירשם
              כהכנסה עצמאית (ללא איש קשר) תחת הקטגוריה שתבחר, ותופיע בטאב הכנסות.
            </p>
            <div>
              <label className="label">קטגוריה</label>
              <select className="input" value={incomeCat} onChange={(e) => setIncomeCat(e.target.value)}>
                <option value="">— בחר קטגוריה —</option>
                {categories.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.mainCategory} › {c.category}
                  </option>
                ))}
              </select>
            </div>
            <div className="flex justify-end gap-2">
              <button className="btn-secondary" onClick={() => setIncomeTx(null)}>
                ביטול
              </button>
              <button className="btn-primary" onClick={sendToIncome} disabled={incomeBusy || !incomeCat}>
                {incomeBusy ? "רושם…" : "רשום בהכנסות"}
              </button>
            </div>
          </div>
        )}
      </Modal>
    </div>
  );
}

function ContactPicker({ onPick }: { onPick: (contactId: number) => void }) {
  const [q, setQ] = useState("");
  const [hits, setHits] = useState<ContactHit[]>([]);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const t = setTimeout(async () => {
      if (!q.trim()) {
        setHits([]);
        return;
      }
      setBusy(true);
      try {
        setHits(await api<ContactHit[]>(`/api/contacts?q=${encodeURIComponent(q.trim())}`));
      } finally {
        setBusy(false);
      }
    }, 250);
    return () => clearTimeout(t);
  }, [q]);

  return (
    <div className="space-y-3">
      <input
        className="input"
        placeholder="חיפוש איש קשר (שם או טלפון)…"
        value={q}
        onChange={(e) => setQ(e.target.value)}
        autoFocus
      />
      {busy ? (
        <p className="py-4 text-center text-sm text-slate-400">מחפש…</p>
      ) : hits.length === 0 ? (
        <p className="py-4 text-center text-sm text-slate-400">{q.trim() ? "לא נמצאו אנשי קשר" : "הקלד לחיפוש"}</p>
      ) : (
        <ul className="max-h-72 space-y-1 overflow-y-auto">
          {hits.slice(0, 30).map((c) => (
            <li key={c.id}>
              <button
                onClick={() => onPick(c.id)}
                className="flex w-full items-center justify-between rounded-lg border border-slate-100 px-3 py-2 text-right text-sm hover:border-brand-200 hover:bg-brand-50/40"
              >
                <span className="font-medium text-slate-800">
                  {c.firstName} {c.lastName ?? ""}
                </span>
                <span className="num text-xs text-slate-400" dir="ltr">{c.phone ?? ""}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

// --- דוח קופה: הכנסות מול הוצאות לפי קטגוריה ---------------------------------
interface CatOpt {
  id: number;
  category: string;
  mainCategory: string;
}
interface StmtSection {
  count: number;
  committed: number;
  paid: number;
  payments: number;
  future: number;
  failed: number;
  passedCount: number;
  failedCount: number;
  debt: number;
  debtDue: number;
  byCurrency: { currency: number; label: string; paid: number; paidIls: number }[];
  byMethod: { method: string; label: string; amount: number }[];
}
interface Statement {
  category: string;
  income: StmtSection;
  expense: StmtSection;
}

function yearsAgoISO(n: number) {
  const d = new Date();
  d.setFullYear(d.getFullYear() - n);
  return d.toISOString().slice(0, 10);
}
function todayISO() {
  return new Date().toISOString().slice(0, 10);
}

// ---- Printable קופה statement (opens the browser print dialog → Save as PDF) ----
function esc(s: unknown): string {
  return String(s ?? "").replace(/[&<>"]/g, (c) =>
    c === "&" ? "&amp;" : c === "<" ? "&lt;" : c === ">" ? "&gt;" : "&quot;",
  );
}

function printSectionHtml(title: string, cls: string, s: StmtSection, debtLabel: string): string {
  const curRows = s.byCurrency.length
    ? s.byCurrency
        .map(
          (c) =>
            `<tr><td>${esc(c.label)}</td><td class="l">${esc(formatCurrency(c.paid, c.currency))}</td><td class="l">${esc(formatCurrency(c.paidIls))}</td></tr>`,
        )
        .join("")
    : `<tr><td colspan="3" class="muted">—</td></tr>`;
  const methRows = s.byMethod.length
    ? s.byMethod
        .map((m) => `<tr><td>${esc(m.label)}</td><td class="l b">${esc(formatCurrency(m.amount))}</td></tr>`)
        .join("")
    : `<tr><td class="muted">—</td></tr>`;
  const row = (l: string, v: string, cls2 = "") => `<div class="tr ${cls2}"><span class="muted">${l}</span><span>${v}</span></div>`;
  const debtCls = s.debt > 0 ? "neg" : "pos";
  const dueCls = s.debtDue > 0 ? "neg" : "pos";
  return `
  <div class="section">
    <div class="sec-head ${cls}">${esc(title)}</div>
    <div class="sec-body">
      <div><div class="lbl">לפי מטבע</div><table><thead><tr><th>מטבע</th><th class="l">שולם</th><th class="l">בשקלים</th></tr></thead><tbody>${curRows}</tbody></table></div>
      <div><div class="lbl">לפי אמצעי תשלום</div><table><tbody>${methRows}</tbody></table></div>
      <div class="totals">
        ${row("מספר התחייבויות", esc(s.count.toLocaleString("he-IL")))}
        ${row("סך התחייבויות", `<b>${esc(formatCurrency(s.committed))}</b>`)}
        ${row("סך תשלומים (פעיל)", esc(formatCurrency(s.payments)), "sep")}
        ${row("↳ עתידי (נותר לחיוב)", `<span class="muted">${esc(formatCurrency(s.future))}</span>`)}
        ${row(`✓ עברו בהצלחה${s.passedCount ? ` · ${s.passedCount}` : ""}`, `<span class="pos b">${esc(formatCurrency(s.paid))}</span>`, "sep")}
        ${row(`✗ לא עברו${s.failedCount ? ` · ${s.failedCount}` : ""}`, `<span class="neg b">${esc(formatCurrency(s.failed))}</span>`)}
        ${row(`${s.debt < 0 ? "יתרת זכות" : debtLabel} (התחייבויות − שולם)`, `<span class="${debtCls} big">${esc(formatCurrency(Math.abs(s.debt)))}</span>`, "sep")}
        ${row(`${debtLabel} לגבייה (ללא עתידיים)`, `<span class="${dueCls} big">${esc(formatCurrency(Math.abs(s.debtDue)))}</span>`)}
      </div>
    </div>
  </div>`;
}

// Shared statement styles — scoped under .stmt-root so the SAME markup renders
// identically on-screen and in the printed PDF (single source of truth).
const STATEMENT_STYLES = `
  @page { size: A4; margin: 14mm; }
  .stmt-root, .stmt-root * { box-sizing: border-box; }
  .stmt-root { font-family: "Segoe UI", Arial, "Noto Sans Hebrew", sans-serif; color: #1f2937; direction: rtl; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
  .stmt-root .head { display: flex; justify-content: space-between; align-items: center; border-bottom: 3px solid #6366f1; padding-bottom: 12px; margin-bottom: 22px; }
  .stmt-root .head-right { display: flex; align-items: center; gap: 14px; }
  .stmt-root .logo { height: 58px; width: 58px; object-fit: contain; }
  .stmt-root .title { font-size: 22px; font-weight: 800; color: #4338ca; }
  .stmt-root .sub { color: #6b7280; font-size: 12.5px; margin-top: 4px; }
  .stmt-root .org { text-align: left; color: #6366f1; font-weight: 800; font-size: 14px; }
  .stmt-root .org small { display: block; font-weight: 400; color: #9ca3af; margin-top: 3px; }
  .stmt-root .section { margin-bottom: 20px; border: 1px solid #e5e7eb; border-radius: 10px; overflow: hidden; break-inside: avoid; }
  .stmt-root .sec-head { padding: 8px 14px; color: #fff; font-weight: 800; font-size: 15px; }
  .stmt-root .sec-head.income { background: #059669; }
  .stmt-root .sec-head.expense { background: #e11d48; }
  .stmt-root .sec-body { display: grid; grid-template-columns: 1fr 1fr 1.15fr; gap: 18px; padding: 14px; }
  .stmt-root table { width: 100%; border-collapse: collapse; font-size: 12px; }
  .stmt-root th { text-align: right; color: #9ca3af; font-weight: 700; font-size: 10.5px; border-bottom: 1px solid #eee; padding: 4px 0; }
  .stmt-root td { padding: 4px 0; border-bottom: 1px solid #f3f4f6; }
  .stmt-root .l { text-align: left; }
  .stmt-root .b { font-weight: 600; }
  .stmt-root .muted { color: #9ca3af; }
  .stmt-root .lbl { color: #9ca3af; font-size: 10.5px; font-weight: 700; margin-bottom: 7px; letter-spacing: .02em; }
  .stmt-root .totals { background: #f5f3ff; border: 1px solid #e0e7ff; border-radius: 8px; padding: 10px 12px; }
  .stmt-root .tr { display: flex; justify-content: space-between; padding: 3px 0; font-size: 12.5px; }
  .stmt-root .tr.sep { border-top: 1px solid #e0e7ff; margin-top: 4px; padding-top: 7px; }
  .stmt-root .pos { color: #059669; }
  .stmt-root .neg { color: #e11d48; }
  .stmt-root .big { font-weight: 800; font-size: 13.5px; }
  .stmt-root .net { display: flex; gap: 14px; margin-top: 4px; }
  .stmt-root .net .box { flex: 1; text-align: center; border: 1px solid #e5e7eb; border-radius: 10px; padding: 12px; }
  .stmt-root .net .k { font-size: 11px; color: #9ca3af; font-weight: 700; margin-top: 4px; }
  .stmt-root .net .v { font-size: 20px; font-weight: 800; }
  .stmt-root .foot { margin-top: 18px; text-align: center; color: #a5b4fc; font-size: 10px; }
`;

function statementInnerHtml(data: Statement, from: string, to: string, logoSrc: string): string {
  const net = data.income.paid - data.expense.paid;
  return `
  <div class="head">
    <div class="head-right">
      ${logoSrc ? `<img class="logo" src="${esc(logoSrc)}" alt="לוגו">` : ""}
      <div><div class="title">דוח קופה — ${esc(data.category)}</div><div class="sub">טווח תאריכים: ${esc(formatDate(from))} — ${esc(formatDate(to))}</div></div>
    </div>
    <div class="org">דברי אלקים חיים<small>הופק: ${esc(formatDate(todayISO()))}</small></div>
  </div>
  ${printSectionHtml("הכנסות", "income", data.income, "חוב")}
  ${printSectionHtml("הוצאות", "expense", data.expense, "יתרה")}
  <div class="net">
    <div class="box"><div class="v pos">${esc(formatCurrency(data.income.paid))}</div><div class="k">סך הכנסות (שולם)</div></div>
    <div class="box"><div class="v neg">${esc(formatCurrency(data.expense.paid))}</div><div class="k">סך הוצאות (שולם)</div></div>
    <div class="box"><div class="v" style="color:#6366f1">${esc(formatCurrency(net))}</div><div class="k">נטו</div></div>
  </div>
  <div class="foot">הופק ממערכת ניהול כספים · דברי אלקים חיים</div>`;
}

function statementDocHtml(data: Statement, from: string, to: string, logoSrc: string): string {
  return `<!doctype html><html dir="rtl" lang="he"><head><meta charset="utf-8"><title>דוח קופה — ${esc(data.category)}</title>
<style>body{margin:0}${STATEMENT_STYLES}</style></head><body><div class="stmt-root" style="padding:2px">${statementInnerHtml(data, from, to, logoSrc)}</div></body></html>`;
}

function printStatement(data: Statement, from: string, to: string) {
  const logoSrc = `${window.location.origin}/logo.png`;
  const html = statementDocHtml(data, from, to, logoSrc);
  const iframe = document.createElement("iframe");
  iframe.style.cssText = "position:fixed;right:0;bottom:0;width:0;height:0;border:0;";
  document.body.appendChild(iframe);
  const doc = iframe.contentWindow?.document;
  if (!doc) return;
  doc.open();
  doc.write(html);
  doc.close();
  const go = () => {
    iframe.contentWindow?.focus();
    iframe.contentWindow?.print();
    setTimeout(() => iframe.remove(), 1500);
  };
  // Wait for the logo so it's included in the PDF (with a fallback timeout).
  const img = doc.querySelector("img");
  if (img && !img.complete) {
    img.addEventListener("load", go, { once: true });
    img.addEventListener("error", go, { once: true });
    setTimeout(go, 2500);
  } else {
    setTimeout(go, 400);
  }
}

function CategoriesReport() {
  const [cats, setCats] = useState<CatOpt[]>([]);
  const [categoryId, setCategoryId] = useState<number | "">("");
  const [from, setFrom] = useState(yearsAgoISO(3));
  const [to, setTo] = useState(todayISO());
  const [data, setData] = useState<Statement | null>(null);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    api<CatOpt[]>("/api/categories")
      .then(setCats)
      .catch(() => {});
  }, []);
  useEffect(() => {
    if (!categoryId) {
      setData(null);
      return;
    }
    // Latest-wins guard: when the filters change quickly, make sure a slow earlier
    // request can't resolve after and overwrite the current one's result.
    let cancelled = false;
    setLoading(true);
    api<Statement>(`/api/reports/category-statement?categoryId=${categoryId}&from=${from}&to=${to}`)
      .then((d) => {
        if (!cancelled) setData(d);
      })
      .catch(() => {
        if (!cancelled) setData(null);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [categoryId, from, to]);

  return (
    <div className="space-y-4">
      {/* Controls */}
      <div className="card flex flex-wrap items-end gap-4 p-4">
        <div>
          <label className="label">קופה / קטגוריה</label>
          <select
            className="input !w-auto min-w-[14rem]"
            value={categoryId}
            onChange={(e) => setCategoryId(e.target.value ? Number(e.target.value) : "")}
          >
            <option value="">— בחר קטגוריה —</option>
            {cats.map((c) => (
              <option key={c.id} value={c.id}>
                {c.mainCategory} › {c.category}
              </option>
            ))}
          </select>
        </div>
        <div>
          <label className="label">מתאריך</label>
          <input type="date" className="input !w-auto" value={from} onChange={(e) => setFrom(e.target.value)} />
        </div>
        <div>
          <label className="label">עד תאריך</label>
          <input type="date" className="input !w-auto" value={to} onChange={(e) => setTo(e.target.value)} />
        </div>
      </div>

      {!categoryId ? (
        <div className="card p-10 text-center text-slate-400">בחר קטגוריה כדי לצפות בדוח</div>
      ) : loading || !data ? (
        <div className="card p-10 text-center text-slate-400">טוען…</div>
      ) : (
        <>
          {/* Toolbar (not part of the printed page) */}
          <div className="flex flex-wrap items-center justify-between gap-3">
            <p className="text-xs text-slate-400">תצוגה מקדימה — זהה למה שיודפס</p>
            <button
              className="btn-primary flex items-center gap-2 !py-2"
              onClick={() => printStatement(data, from, to)}
            >
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <polyline points="6 9 6 2 18 2 18 9" />
                <path d="M6 18H4a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2h-2" />
                <rect x="6" y="14" width="12" height="8" />
              </svg>
              הדפסה / שמירה כ-PDF
            </button>
          </div>

          {/* The report — same markup as the PDF (single source of truth) */}
          <div className="overflow-x-auto">
            <div
              className="mx-auto max-w-[900px] rounded-xl bg-white p-7 shadow-sm ring-1 ring-slate-200"
              style={{ minWidth: 700 }}
            >
              <style dangerouslySetInnerHTML={{ __html: STATEMENT_STYLES }} />
              <div
                className="stmt-root"
                dangerouslySetInnerHTML={{ __html: statementInnerHtml(data, from, to, "/logo.png") }}
              />
            </div>
          </div>
        </>
      )}
    </div>
  );
}
