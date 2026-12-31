"use client";

import { Fragment, useEffect, useState, useCallback } from "react";
import { deleteTransactionEverywhere } from "@/lib/deleteTransaction";
import { api, peek } from "@/lib/client";
import { formatCurrency, formatMoney, formatDate } from "@/lib/format";
import { PAYMENT_METHOD, statusLabel } from "@/lib/constants";
import { Modal, PageHeader, ObligationStatusBadge, EmptyState, ConfirmButton } from "@/components/ui";
import { ObligationForm, type ObligationData } from "@/components/ObligationForm";
import { TransactionForm, type TransactionData } from "@/components/TransactionForm";
import { ObligationDetailModal } from "@/components/ObligationDetailModal";
import { BulkImport } from "@/components/BulkImport";
import { ChargeForm } from "@/components/ChargeForm";

interface Obligation {
  id: number;
  recurringAmount: number;
  currency: number;
  amountIls: number | null;
  numPayments: number;
  status: string;
  paymentMethod: string;
  startDate: string;
  payerName?: string | null;
  payerPhone?: string | null;
  kesherObligationReference?: string | null;
  comment?: string | null;
  category: { category: string } | null;
  _count: { transactions: number };
}
interface Transaction {
  id: number;
  amount: number;
  currency: number;
  amountIls: number | null;
  transactionDate: string;
  transactionType: string;
  source: string;
  transferredTo: string | null;
  kesherObligationReference?: string | null;
  kesherNumTransaction?: string | null;
  comment: string | null;
  chargeOptionType: string;
  categoryId: number | null;
  statusCode?: number | null;
  bank: string | null;
  branch: string | null;
  account: string | null;
  contactId: number | null;
  contact: { firstName: string; lastName: string | null } | null;
  category: { category: string } | null;
  obligation: { category: { category: string } | null } | null;
}
interface Row {
  key: string;
  date: string;
  o?: Obligation;
  t?: Transaction;
}
const FAILED_CODES = new Set([5, 6, 7, 9, 14, 15, 16, 23]);
type RowState = "ok" | "bad" | "cancelled";
const rowState = (r: Row): RowState => {
  if (r.o) {
    if (["cancelled", "bank_auth_cancelled", "payment_method_cancelled"].includes(r.o.status)) return "cancelled";
    if (r.o.status === "init_error") return "bad";
    return "ok";
  }
  const t = r.t!;
  if (t.transactionType === "credit" || t.statusCode === 22) return "cancelled";
  if (t.statusCode != null && FAILED_CODES.has(t.statusCode)) return "bad";
  return "ok";
};
function TxStatusChip({ state }: { state: RowState }) {
  const cls = state === "ok" ? "bg-green-100 text-green-700" : state === "bad" ? "bg-red-100 text-red-700" : "bg-gray-200 text-gray-600";
  const label = state === "ok" ? "עבר" : state === "bad" ? "לא עבר" : "בוטל / זוכה";
  return <span className={`rounded-full px-2 py-0.5 text-xs font-medium ${cls}`}>{label}</span>;
}
const txCategory = (t: Transaction) => t.category?.category ?? t.obligation?.category?.category ?? null;
type ObligationDetail = ObligationData & {
  id: number;
  category?: { category: string } | null;
  transactions: TransactionData[];
};

export function StandaloneLedger({ kind }: { kind: "income" | "expense" }) {
  const title = kind === "income" ? "הכנסות" : "הוצאות";
  const oblPath = `/api/obligations?standalone=true&kind=${kind}`;
  const txPath = `/api/transactions?loose=true&kind=${kind}`;
  // Seed from the last fetch in this tab (stale-while-revalidate): returning to the tab shows data at once.
  const [obligations, setObligations] = useState<Obligation[]>(() => peek<Obligation[]>(oblPath) ?? []);
  const [transactions, setTransactions] = useState<Transaction[]>(() => peek<Transaction[]>(txPath) ?? []);
  const [loading, setLoading] = useState(() => !peek(oblPath));
  const [oblOpen, setOblOpen] = useState(false);
  const [txOpen, setTxOpen] = useState(false);
  const [bulkOpen, setBulkOpen] = useState(false);
  const [noNameOpen, setNoNameOpen] = useState(false);
  const [statusFilter, setStatusFilter] = useState<"" | RowState>("");
  const [catFilter, setCatFilter] = useState("");
  const [search, setSearch] = useState("");
  const [dateAsc, setDateAsc] = useState(false);
  const [editTx, setEditTx] = useState<Transaction | null>(null);
  // The obligation whose transactions are being viewed (fetched on click).
  const [detail, setDetail] = useState<ObligationDetail | null>(null);

  async function removeTx(id: number) {
    if (!(await deleteTransactionEverywhere(id))) return;
    load();
  }

  const load = useCallback(async () => {
    if (!peek(oblPath)) setLoading(true);
    const [obl, tx] = await Promise.all([
      api<Obligation[]>(oblPath),
      // Loose entries (not tied to an obligation) — may be linked to a customer (שייך).
      api<Transaction[]>(txPath),
    ]);
    setObligations(obl);
    setTransactions(tx);
    setLoading(false);
  }, [kind, oblPath, txPath]);

  useEffect(() => {
    load();
  }, [load]);

  const openObligation = useCallback(async (id: number) => {
    const data = await api<ObligationDetail>(`/api/obligations/${id}`);
    setDetail({ ...data, transactions: data.transactions ?? [] });
  }, []);

  const reloadDetail = useCallback(async () => {
    if (!detail) return;
    const data = await api<ObligationDetail>(`/api/obligations/${detail.id}`);
    setDetail({ ...data, transactions: data.transactions ?? [] });
  }, [detail]);

  const categories = [
    ...new Set([
      ...obligations.map((o) => o.category?.category),
      ...transactions.map((t) => txCategory(t)),
    ].filter(Boolean)),
  ].sort((a, b) => String(a).localeCompare(String(b), "he")) as string[];
  // Free-text search over every visible field, then newest-first by date.
  const words = search.trim().split(/\s+/).filter(Boolean);
  const matches = (hay: string) => words.every((w) => hay.includes(w));
  const byDate = (x: string, y: string) =>
    dateAsc ? new Date(x).getTime() - new Date(y).getTime() : new Date(y).getTime() - new Date(x).getTime();
  const shown = obligations
    .filter((o) => !catFilter || o.category?.category === catFilter)
    .filter((o) =>
      matches(
        [
          o.category?.category,
          o.payerName,
          o.payerPhone,
          o.comment,
          o.kesherObligationReference,
          String(Number(o.recurringAmount)),
          formatDate(o.startDate),
          statusLabel(PAYMENT_METHOD, o.paymentMethod),
        ]
          .filter(Boolean)
          .join(" "),
      ),
    )
    .sort((x, y) => byDate(x.startDate, y.startDate));
  const shownTx = transactions
    .filter((t) => !catFilter || txCategory(t) === catFilter)
    .filter((t) =>
      matches(
        [
          t.contact ? `${t.contact.firstName} ${t.contact.lastName ?? ""}` : "",
          txCategory(t),
          t.transferredTo,
          t.comment,
          t.kesherObligationReference,
          t.kesherNumTransaction,
          String(Number(t.amount)),
          formatDate(t.transactionDate),
          statusLabel(PAYMENT_METHOD, t.chargeOptionType),
        ]
          .filter(Boolean)
          .join(" "),
      ),
    )
    .sort((x, y) => byDate(x.transactionDate, y.transactionDate));

  const totalObl = shown
    .filter((o) => o.status === "active")
    .reduce((s, o) => s + Number(o.recurringAmount), 0);
  const totalTx = shownTx.reduce((s, t) => s + Number(t.amount), 0);
  // ONE table: every obligation, plus every loose transaction that is not already that obligation's payment.
  const oblRefs = new Set(obligations.map((o) => o.kesherObligationReference).filter(Boolean) as string[]);
  const rows: Row[] = [
    ...shown.map((o): Row => ({ key: `o${o.id}`, date: o.startDate, o })),
    ...shownTx
      .filter((t) => !(t.kesherObligationReference && oblRefs.has(t.kesherObligationReference)))
      .map((t): Row => ({ key: `t${t.id}`, date: t.transactionDate, t })),
  ]
    .filter((r) => !statusFilter || rowState(r) === statusFilter)
    .sort((x, y) => byDate(x.date, y.date));
  // Month headers: computed once per render in a single pass (formatting dates per row inside the JSX was slow).
  const monthFmt = new Intl.DateTimeFormat("he-IL", { month: "long", year: "numeric", timeZone: "Asia/Jerusalem" });
  const [collapsedMonths, setCollapsedMonths] = useState<Set<string>>(new Set());
  const toggleMonth = (k: string) =>
    setCollapsedMonths((p) => {
      const n = new Set(p);
      if (n.has(k)) n.delete(k);
      else n.add(k);
      return n;
    });
  const monthKeys = rows.map((r) => monthFmt.format(new Date(r.date)));
  const monthInfo = new Map<string, { count: number; sum: number }>();
  rows.forEach((r, i) => {
    const info = monthInfo.get(monthKeys[i]) ?? { count: 0, sum: 0 };
    info.count += 1;
    if (rowState(r) === "ok") info.sum += Number(r.o ? r.o.amountIls ?? r.o.recurringAmount : r.t!.amountIls ?? r.t!.amount);
    monthInfo.set(monthKeys[i], info);
  });

  return (
    <div>
      <PageHeader
        title={title}
        subtitle={`רשומות עצמאיות (ללא איש קשר) מסוג ${kind === "income" ? "הכנסה" : "הוצאה"}`}
        action={
          <div className="flex gap-2">
            {kind === "income" && (
              <button className="btn-secondary" onClick={() => setNoNameOpen(true)}>
                💳 הכנסה באשראי ללא שם
              </button>
            )}
            {kind === "income" && (
              <button className="btn-secondary" onClick={() => setBulkOpen(true)}>
                🔗 ייבוא מרוכז מקשר (Excel)
              </button>
            )}
            <button className="btn-primary" onClick={() => setTxOpen(true)}>
              + עסקה ידנית
            </button>
          </div>
        }
      />

      <div className="mb-4 grid grid-cols-1 gap-4 sm:grid-cols-3">
        <div className="card p-5">
          <div className="text-sm text-gray-500">
            מספר רשומות{catFilter ? ` · ${catFilter}` : ""}
          </div>
          <div className="mt-1 text-2xl font-bold text-gray-800">{rows.length}</div>
        </div>
        <div className="card p-5">
          <div className="text-sm text-gray-500">סה״כ התחייבויות פעילות (חודשי)</div>
          <div className="mt-1 text-2xl font-bold text-brand-600">{formatCurrency(totalObl)}</div>
        </div>
        <div className="card p-5">
          <div className="text-sm text-gray-500">סה״כ עסקאות</div>
          <div className="mt-1 text-2xl font-bold text-gray-800">{formatCurrency(totalTx)}</div>
        </div>
      </div>

      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        {shown.length > 0 ? (
          <span className="text-sm text-gray-400">לחיצה על שורה עם ‹ פותחת את פרטי ההתחייבות והעסקאות שלה</span>
        ) : (
          <span />
        )}
        <div className="flex flex-wrap items-center gap-2">
          <input
            type="search"
            className="input max-w-[16rem] !py-1.5 text-sm"
            placeholder="🔍 חיפוש (שם, קטגוריה, סכום, תאריך, אסמכתא, הערה…)"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
          <label className="text-sm text-gray-500">סטטוס</label>
          <select
            className="input max-w-[12rem] !py-1.5 text-sm"
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value as "" | RowState)}
          >
            <option value="">הכל</option>
            <option value="ok">עבר</option>
            <option value="bad">לא עבר</option>
            <option value="cancelled">בוטל / זוכה</option>
          </select>
          <label className="text-sm text-gray-500">קטגוריה</label>
          <select
            className="input max-w-[16rem] !py-1.5 text-sm"
            value={catFilter}
            onChange={(e) => setCatFilter(e.target.value)}
          >
            <option value="">כל הקטגוריות ({obligations.length})</option>
            {categories.map((c) => (
              <option key={c} value={c}>
                {c}
              </option>
            ))}
          </select>
        </div>
      </div>

      {loading ? (
        <div className="card p-8 text-center text-gray-400">טוען…</div>
      ) : rows.length === 0 ? (
        <EmptyState message={search || catFilter || statusFilter ? "אין רשומות תואמות" : "אין רשומות"} />
      ) : (
        <div className="card overflow-x-auto">
          <div className="flex justify-end border-b border-gray-100 px-3 py-2">
            <button
              type="button"
              className="text-sm font-medium text-brand-600 hover:underline"
              onClick={() => setCollapsedMonths(collapsedMonths.size > 0 ? new Set() : new Set(monthKeys))}
            >
              {collapsedMonths.size > 0 ? "פרוס הכל" : "כווץ הכל"}
            </button>
          </div>
          <table className="w-full">
            <thead className="border-b border-gray-200 bg-gray-50">
              <tr>
                <th className="th cursor-pointer select-none" onClick={() => setDateAsc((v) => !v)} title="מיון לפי תאריך">
                  תאריך {dateAsc ? "▲" : "▼"}
                </th>
                <th className="th">לקוח</th>
                <th className="th">קטגוריה</th>
                <th className="th">סכום</th>
                <th className="th">אמצעי</th>
                <th className="th">אסמכתא קשר</th>
                <th className="th">סטטוס</th>
                <th className="th">הערה</th>
                <th className="th"></th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-100">
              {rows.map((r, idx) => {
                const mKey = monthKeys[idx];
                const newMonth = idx === 0 || monthKeys[idx - 1] !== mKey;
                const inMonth = newMonth ? monthInfo.get(mKey)! : { count: 0, sum: 0 };
                const monthSum = inMonth.sum;
                const o = r.o;
                const t = r.t;
                return (
                  <Fragment key={r.key}>
                    {newMonth && idx > 0 && (
                      <tr aria-hidden="true" className="!border-0">
                        <td colSpan={9} className="!border-0 bg-white p-0" style={{ height: 14 }} />
                      </tr>
                    )}
                    {newMonth && (
                      <tr className="cursor-pointer border-y-2 border-brand-200 bg-brand-50 hover:bg-brand-100/70" onClick={() => toggleMonth(mKey)}>
                        <td colSpan={9} className="px-4 py-3.5 text-base font-bold text-brand-700">
                          <span className="ml-2 text-brand-400">{collapsedMonths.has(mKey) ? "▸" : "▾"}</span>
                          {mKey} · {inMonth.count} רשומות · עבר: {formatCurrency(monthSum)}
                        </td>
                      </tr>
                    )}
                    {collapsedMonths.has(mKey) ? null : o ? (
                      <tr className="cursor-pointer hover:bg-gray-50" onClick={() => openObligation(o.id)}>
                        <td className="td num whitespace-nowrap text-gray-500">{formatDate(o.startDate)}</td>
                        <td className="td">{o.payerName || "—"}</td>
                        <td className="td font-medium">{o.category?.category ?? "—"}</td>
                        <td className="td">
                          {formatMoney(o.recurringAmount, o.currency, o.amountIls)}
                          {o.numPayments > 1 && (
                            <span className="mr-1 text-xs text-gray-400">
                              × {o.numPayments === 9999 ? "ללא הגבלה" : o.numPayments}
                            </span>
                          )}
                        </td>
                        <td className="td text-gray-500">{statusLabel(PAYMENT_METHOD, o.paymentMethod)}</td>
                        <td className="td num text-xs text-gray-500" dir="ltr">{o.kesherObligationReference || "—"}</td>
                        <td className="td"><ObligationStatusBadge status={o.status} /></td>
                        <td className="td text-gray-500">{o.comment || ""}</td>
                        <td className="td text-left text-brand-600">‹</td>
                      </tr>
                    ) : (
                      t && (
                        <tr className="hover:bg-gray-50">
                          <td className="td num whitespace-nowrap text-gray-500">{formatDate(t.transactionDate)}</td>
                          <td className="td">
                            {t.contact ? `${t.contact.firstName} ${t.contact.lastName ?? ""}`.trim() : t.transferredTo || "—"}
                          </td>
                          <td className="td font-medium">{txCategory(t) ?? "—"}</td>
                          <td className="td">{formatMoney(t.amount, t.currency, t.amountIls)}</td>
                          <td className="td text-gray-500">{statusLabel(PAYMENT_METHOD, t.chargeOptionType)}</td>
                          <td className="td num text-xs text-gray-500" dir="ltr">
                            {t.kesherObligationReference || t.kesherNumTransaction || "—"}
                          </td>
                          <td className="td"><TxStatusChip state={rowState(r)} /></td>
                          <td className="td text-gray-500">{t.comment || ""}</td>
                          <td className="td whitespace-nowrap text-left">
                      {t.source === "api" ? (
                        t.kesherNumTransaction ? (
                          <ConfirmButton
                            className="text-sm text-red-600 hover:underline"
                            message="לבטל את החיוב בקשר ולמחוק את העסקה?"
                            onConfirm={() => removeTx(t.id)}
                          >
                            ביטול
                          </ConfirmButton>
                        ) : (
                          <span className="whitespace-nowrap text-xs text-gray-400" title="עסקת קשר — לקריאה בלבד">
                            🔒 קשר
                          </span>
                        )
                      ) : (
                        <>
                          <button className="text-sm text-brand-600 hover:underline" onClick={() => setEditTx(t)}>
                            עריכה
                          </button>
                          <ConfirmButton
                            className="mr-3 text-sm text-red-600 hover:underline"
                            message="למחוק את העסקה?"
                            onConfirm={() => removeTx(t.id)}
                          >
                            מחיקה
                          </ConfirmButton>
                        </>
                      )}
                    </td>
                        </tr>
                      )
                    )}
                  </Fragment>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {kind === "income" && (
        <Modal open={bulkOpen} onClose={() => setBulkOpen(false)} title="ייבוא מרוכז מקשר (Excel)" wide>
          <BulkImport mode="byCategory" onDone={load} />
        </Modal>
      )}
      <Modal open={noNameOpen} onClose={() => setNoNameOpen(false)} title="הכנסה באשראי ללא שם" wide>
        <ChargeForm
          fixedKind="income"
          onDone={() => {
            setNoNameOpen(false);
            load();
          }}
          onCancel={() => setNoNameOpen(false)}
        />
      </Modal>
      <Modal open={oblOpen} onClose={() => setOblOpen(false)} title={`התחייבות ${title} חדשה`} wide>
        <ObligationForm
          fixedKind={kind}
          fixedContactId={null}
          categoryScope={kind}
          onSaved={() => {
            setOblOpen(false);
            load();
          }}
          onCancel={() => setOblOpen(false)}
        />
      </Modal>
      <Modal open={txOpen} onClose={() => setTxOpen(false)} title={`עסקת ${title} חדשה`} wide>
        <TransactionForm
          fixedKind={kind}
          fixedContactId={null}
          obligations={obligations}
          onSaved={() => {
            setTxOpen(false);
            load();
          }}
          onCancel={() => setTxOpen(false)}
        />
      </Modal>

      <Modal open={!!editTx} onClose={() => setEditTx(null)} title={`עריכת עסקת ${title}`} wide>
        {editTx && (
          <TransactionForm
            transaction={editTx}
            fixedKind={kind}
            fixedContactId={null}
            onSaved={() => {
              setEditTx(null);
              load();
            }}
            onCancel={() => setEditTx(null)}
          />
        )}
      </Modal>

      <Modal
        open={!!detail}
        onClose={() => setDetail(null)}
        title={`התחייבות · ${detail?.category?.category ?? title}`}
        xwide
      >
        {detail && (
          <ObligationDetailModal
            obligation={detail}
            transactions={detail.transactions}
            contactId={null}
            onChanged={() => {
              reloadDetail();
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

