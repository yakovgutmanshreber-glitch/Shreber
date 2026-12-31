"use client";

import { openSaved } from "@/components/DonationFiles";
import { EmailToInput } from "@/components/EmailToInput";
import { isHiddenDonation, cleanNote, parsePaid, PAID_METHODS } from "@/lib/donation-hidden";
import { confirmDialog, uiAlert } from "@/components/AppDialog";
import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { api, peek } from "@/lib/client";
import { usePersistedState } from "@/lib/usePersistedState";
import { formatCurrency, formatDate } from "@/lib/format";
import { CURRENCY } from "@/lib/constants";
import { Modal, EmptyState, ConfirmButton } from "@/components/ui";
import { ListManager } from "@/components/ListManager";
import { AmountInput } from "@/components/AmountInput";
import { SpecialDonationForm as DonationForm } from "@/components/SpecialDonationForm";
import { DonationChargeModal } from "@/components/DonationChargeModal";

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
// Highest number first (…400, 399, …); names without a number keep their order, after the numbered ones.
function byNumberDesc<T extends { category: string }>(list: T[]): T[] {
  const num = (x: T) => {
    const m = x.category.match(/\d+/);
    return m ? Number(m[0]) : null;
  };
  return list
    .map((x, i) => ({ x, i, n: num(x) }))
    .sort((a, b) => (a.n != null && b.n != null ? b.n - a.n || a.i - b.i : a.n != null ? -1 : b.n != null ? 1 : a.i - b.i))
    .map((o) => o.x);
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
  autoPaid?: number;
  autoMethod?: string | null;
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
  const [gilyonot, setGilyonot] = useState<Gilyon[]>(byNumberDesc(cached?.gilyonot ?? []));
  const [latestGilyonId, setLatestGilyonId] = useState<number | null>(cached?.latestGilyonId ?? null);
  const [contacts, setContacts] = useState<ContactLite[]>(() => peek<ContactLite[]>("/api/contacts") ?? []);
  const [loading, setLoading] = useState(!cached);
  const [open, setOpen] = useState(false);
  const [manageOpen, setManageOpen] = useState(false);
  const [chargeRow, setChargeRow] = useState<Row | null>(null);
  const [editing, setEditing] = useState<Row | null>(null);
  const [preselectGilyon, setPreselectGilyon] = useState<number | null>(null); // gilyon for a new record
  const [filterGilyon, setFilterGilyon] = usePersistedState("sd:filterGilyon", ""); // "" = all
  // Which category groups are expanded (default: all collapsed).
  const [expanded, setExpanded] = usePersistedState<number[]>("sd:expanded", []);
  const [onlyInGilyon, setOnlyInGilyon] = usePersistedState("sd:onlyInGilyon", false); // only records that entered the gilyon
  const [options, setOptions] = useState<ListOption[]>(() => peek<ListOption[]>("/api/list-options") ?? []);
  const [summaries, setSummaries] = useState<Record<number, ContactSummary>>(cached?.contactSummaries ?? {});
  const [months, setMonths] = usePersistedState("sd:months", 3); // שיחות window
  const [threshold, setThreshold] = usePersistedState<number | "">("sd:threshold", ""); // obligation amount filter

  const [fileMap, setFileMap] = useState<Record<string, { id: number; name: string; type: string }[]>>({});
  const load = useCallback(async () => {
    api<Record<string, { id: number; name: string; type: string }[]>>("/api/special-donation-files?all=1").then(setFileMap).catch(() => {});
    const [data, cts, opts] = await Promise.all([
      api<SDData>("/api/special-donations"),
      api<ContactLite[]>("/api/contacts"),
      api<ListOption[]>("/api/list-options"),
    ]);
    setRecords(data.records);
    setGilyonot(byNumberDesc(data.gilyonot));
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
      uiAlert(e instanceof Error ? e.message : "שגיאה");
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
      uiAlert(e instanceof Error ? e.message : "שגיאה");
    }
  }

  async function changeDonationType(r: Row, value: string) {
    try {
      await api(`/api/special-donations/${r.id}`, { method: "PATCH", body: { donationType: value || null } });
      load();
    } catch (e) {
      uiAlert(e instanceof Error ? e.message : "שגיאה");
    }
  }

  async function toggleInGilyon(r: Row) {
    try {
      await api(`/api/special-donations/${r.id}`, { method: "PATCH", body: { inGilyon: !r.inGilyon } });
      load();
    } catch (e) {
      uiAlert(e instanceof Error ? e.message : "שגיאה");
    }
  }

  // Which records to print: any combination of the three groups (a row is printed if
  // it matches ANY ticked group).
  // The options open as a dropdown under the print button (fixed at its position).
  const [printFor, setPrintFor] = useState<{ id: number; name: string; rows: Row[]; top: number; left: number; mode?: "email" } | null>(null);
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
  // Printed / e-mailed gilyon lists are ordered by the occasion (לרגל) in the order the owner set.
  const OCCASION_ORDER = [
    "שלוםזכור|שלוםזכר",
    "הולדתהבן",
    "הולדתהבת",
    "במ|ברמצווה",
    "אירוסיבן",
    "אירוסיבת",
    "נישואיבנו",
    "נישואיבתו",
    "הולדתנכד",
    "הולדתנכדה",
    "אירוסינכד",
    "יאצ|יארצייט",
    "שמחה",
  ].map((x) => x.split("|"));
  const occasionRank = (v: string | null) => {
    const n = (v ?? "").replace(/[\s"'״׳”“’‘`.\-]/g, "");
    const i = OCCASION_ORDER.findIndex((alts) => alts.includes(n));
    return i === -1 ? OCCASION_ORDER.length : i;
  };
  const printMatches = (rows: Row[]) =>
    rows
      .filter(
        (r) =>
          (printOpts.entered && r.inGilyon) ||
          (printOpts.notEntered && !r.inGilyon) ||
          (printOpts.noObligation && r.obligationId == null),
      )
      .map((r, idx) => ({ r, idx }))
      .sort((x, y) => occasionRank(x.r.occasion) - occasionRank(y.r.occasion) || x.idx - y.idx)
      .map((x) => x.r);

  const printRows = () => groups.filter((g) => printCats.includes(g.id)).flatMap((g) => g.rows);
  const printNames = () => groups.filter((g) => printCats.includes(g.id)).map((g) => g.name).join(", ");

  const escHtml = (s: string) =>
    String(s).replace(/[&<>]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" }[c] as string));

  // The participants table as an email body (inline styles — mail clients ignore <style>).
  function gilyonEmailHtml(g: { name: string; rows: Row[] }): string | null {
    const parts = printMatches(g.rows);
    if (parts.length === 0) return null;
    const total = sumLabel(parts);
    const cell = "border:1px solid #d0d0d0;padding:8px 10px;text-align:right;font-size:14px;";
    const body = parts
      .map(
        (r) =>
          `<tr><td style="${cell}">${escHtml(fullName(r.contact))}</td><td style="${cell}">${escHtml(
            r.occasion ?? "",
          )}</td><td style="${cell}">${escHtml(r.donationType ?? "")}</td><td style="${cell}white-space:nowrap">${formatCurrency(
            r.amount,
            r.currency,
          )}</td></tr>`,
      )
      .join("");
    const th = `${cell}background:#f2f2f2;font-weight:bold;`;
    return `<div dir="rtl" style="font-family:Arial,sans-serif;color:#1a1a1a">
      <h2 style="text-align:center;margin:0 0 4px">גיליון: ${escHtml(g.name)}</h2>
      <p style="text-align:center;color:#666;margin:0 0 16px;font-size:14px">${parts.length} רשומות · סה"כ ${total}</p>
      <table style="width:100%;border-collapse:collapse">
        <thead><tr><th style="${th}">שם</th><th style="${th}">לרגל</th><th style="${th}">סוג</th><th style="${th}">סכום</th></tr></thead>
        <tbody>${body}</tbody>
        <tfoot><tr><td colspan="3" style="${cell}font-weight:bold;background:#fafafa">סה"כ</td><td style="${cell}font-weight:bold;background:#fafafa;white-space:nowrap">${total}</td></tr></tfoot>
      </table></div>`;
  }

  const [emailTo, setEmailTo] = usePersistedState("sd:emailTo", "");
  const [emailBusy, setEmailBusy] = useState(false);
  async function emailGilyon(g: { name: string; rows: Row[] }) {
    const html = gilyonEmailHtml(g);
    if (!html) return uiAlert("אין רשומות שמתאימות לבחירה.");
    setEmailBusy(true);
    try {
      await api("/api/special-donations/email", {
        method: "POST",
        body: { to: emailTo.trim(), subject: `גיליון: ${g.name}`, html },
      });
      uiAlert(emailTo.trim() ? `נשלח אל ${emailTo.trim()}` : "נשלח אליך במייל");
      setPrintFor(null);
    } catch (e) {
      uiAlert(e instanceof Error ? e.message : "השליחה נכשלה");
    } finally {
      setEmailBusy(false);
    }
  }

  // Print the chosen participants of a gilyon.
  function printGilyon(g: { name: string; rows: Row[] }) {
    const esc = escHtml;
    const parts = printMatches(g.rows);
    if (parts.length === 0) return uiAlert("אין רשומות שמתאימות לבחירה.");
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
    if (!w) return uiAlert("החלון נחסם. אפשר חלונות קופצים כדי להדפיס.");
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

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-bold">תרומות לפי קטגוריה</h1>
        </div>
        <div className="flex items-center gap-2">
          {groups.length > 0 && (
            <CategoryPicker
              value={filterGilyon}
              onChange={setFilterGilyon}
              items={groups.map((g) => ({ id: String(g.id), name: g.name }))}
            />
          )}
          <button
            className="btn-secondary whitespace-nowrap"
            title="מעתיק לכאן כל התחייבות הכנסה של איש קשר שקטגוריה שלה מוגדרת לתרומות ועדיין לא מופיעה"
            onClick={async () => {
              if (!(await confirmDialog("להעתיק לכאן את כל ההתחייבויות מקטגוריות תרומה שעדיין לא מופיעות? שורות קיימות לא ישונו."))) return;
              try {
                const r = await api<{ checked: number; created: number }>("/api/special-donations/sync", { method: "POST" });
                uiAlert(r.created ? `הועתקו ${r.created} התחייבויות` : "אין התחייבויות חדשות להעתקה");
                load();
              } catch (e) {
                uiAlert(e instanceof Error ? e.message : "שגיאה");
              }
            }}
          >
            ⇄ העתק התחייבויות חסרות
          </button>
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
        <EmptyState message="אין עדיין תרומות בקטגוריות. הוסף רשומה ראשונה." />
      ) : (
        <div className="space-y-4">
          <div className="flex gap-3 text-xs">
            <button className="text-brand-600 hover:underline" onClick={() => setExpanded(shown.map((g) => g.id))}>
              פתח הכל
            </button>
            <button className="text-brand-600 hover:underline" onClick={() => setExpanded([])}>
              כווץ הכל
            </button>
          </div>
          {shown.map((g) => {
            const isOpen = !!filterGilyon || expanded.includes(g.id);
            return (
            <div key={g.id} className="card overflow-hidden">
              <div
                className="flex cursor-pointer flex-wrap items-center justify-between gap-2 bg-gray-50 px-4 py-3"
                onClick={() => setExpanded((e) => (e.includes(g.id) ? e.filter((x) => x !== g.id) : [...e, g.id]))}
              >
                <span className="font-bold text-gray-800">
                  <span className="ml-2 text-xs text-gray-400">{isOpen ? "▾" : "◂"}</span>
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
                      e.stopPropagation();
                      const r = e.currentTarget.getBoundingClientRect();
                      setPrintCats([g.id]);
                      setPrintFor(printFor?.name === g.name && !printFor.mode ? null : { ...g, top: r.bottom + 6, left: r.left });
                    }}
                  >
                    🖨 הדפס משתתפים
                  </button>
                  <button
                    className="btn-secondary !py-1.5 text-xs"
                    onClick={(e) => {
                      e.stopPropagation();
                      const r = e.currentTarget.getBoundingClientRect();
                      setPrintCats([g.id]);
                      setPrintFor(
                        printFor?.name === g.name && printFor.mode === "email"
                          ? null
                          : { ...g, top: r.bottom + 6, left: r.left, mode: "email" },
                      );
                    }}
                  >
                    ✉ שלח במייל
                  </button>
                </div>
              </div>
              {isOpen && (
              <div className="overflow-x-auto border-t border-gray-200">
                <table className="w-full">
                  <thead className="border-b border-gray-200">
                    <tr>
                      <th className="th">איש קשר</th>
                      <th className="th">לרגל</th>
                      <th className="th">סוג</th>
                      <th className="th">סכום</th>
                      <th className="th">שולם</th>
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
                        <td className="td">
                          <select
                            className="max-w-[9rem] cursor-pointer rounded border border-transparent bg-transparent px-1 py-0.5 text-sm hover:border-gray-300 focus:border-brand-500"
                            value={r.donationType ?? ""}
                            onChange={(e) => changeDonationType(r, e.target.value)}
                            title="לחץ לבחירת סוג"
                          >
                            <option value="">—</option>
                            {r.donationType && !donationTypeOptions.includes(r.donationType) && (
                              <option value={r.donationType}>{r.donationType}</option>
                            )}
                            {donationTypeOptions.map((o) => (
                              <option key={o} value={o}>
                                {o}
                              </option>
                            ))}
                          </select>
                        </td>
                        <td className="td">{formatCurrency(r.amount, r.currency)}</td>
                        <td className="td whitespace-nowrap">
                          {(() => {
                            const manual = parsePaid(r.note);
                            // A linked obligation is the source of truth (always current, all methods);
                            // the typed value is only for rows with no obligation behind them.
                            const p =
                              r.autoPaid && r.autoPaid > 0
                                ? { paid: r.autoPaid, method: r.autoMethod ?? "" }
                                : manual && (manual.paid > 0 || manual.method)
                                  ? manual
                                  : null;
                            return p && (p.paid > 0 || p.method) ? (
                              <span className={p.paid >= Number(r.amount) && p.paid > 0 ? "text-green-700" : "text-amber-700"}>
                                {formatCurrency(p.paid, r.currency)}
                                {p.method ? ` · ${p.method.split(",").map((m) => PAID_METHODS[m] ?? m).join(" + ")}` : ""}
                              </span>
                            ) : (
                              <span className="text-gray-300">—</span>
                            );
                          })()}
                        </td>
                        <td className="td">{formatDate(r.entryDate)}</td>
                        <td className="td text-gray-500">
                          {isHiddenDonation(r.note) && (
                            <span className="ml-1 rounded bg-amber-100 px-1.5 py-0.5 text-[10px] font-semibold text-amber-700">ללא כרטיס</span>
                          )}
                          {cleanNote(r.note) || (isHiddenDonation(r.note) ? "" : "—")}
                          {(fileMap[String(r.id)] ?? []).length > 0 && (
                            <div className="mt-1 flex flex-wrap gap-1">
                              {(fileMap[String(r.id)] ?? []).map((f) => (
                                <button
                                  key={f.id}
                                  type="button"
                                  className="rounded bg-brand-50 px-1.5 py-0.5 text-[11px] text-brand-700 hover:underline"
                                  onClick={() => void openSaved(f.id)}
                                >
                                  📎 {f.name}
                                </button>
                              ))}
                            </div>
                          )}
                        </td>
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
                              className="text-sm font-semibold text-emerald-700 hover:underline"
                              onClick={async () => {
                                if (
                                  !r.obligationId &&
                                  !(await confirmDialog("כדי לחייב תיווצר התחייבות לתשלום לתרומה הזו. להמשיך?"))
                                )
                                  return;
                                setChargeRow(r);
                              }}
                            >
                              חייב
                            </button>
                            <button
                              className="text-sm text-gray-600 hover:underline"
                              onClick={async () => {
                                if (!(await confirmDialog("להעביר להכנסות? השיוך לאיש הקשר יבוטל והתרומה תוסר מכאן."))) return;
                                setRecords((prev) => prev.filter((x) => x.id !== r.id));
                                try {
                                  await api(`/api/special-donations/${r.id}/to-income`, { method: "POST" });
                                } catch (e) {
                                  uiAlert(e instanceof Error ? e.message : "שגיאה");
                                }
                                load();
                              }}
                            >
                              → הכנסות
                            </button>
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
              )}
            </div>
            );
          })}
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

      {chargeRow && (
        <DonationChargeModal
          donation={chargeRow}
          onClose={() => {
            setChargeRow(null);
            load();
          }}
          onChanged={load}
        />
      )}

      {printFor && (
        <>
          <div className="fixed inset-0 z-40" onClick={() => setPrintFor(null)} />
          <div
            className="fixed z-50 w-72 rounded-xl border border-gray-200 bg-white p-4 shadow-xl"
            style={{ top: printFor.top, left: Math.max(8, Math.min(printFor.left, window.innerWidth - 296)) }}
          >
            <p className="mb-2 text-sm font-semibold text-gray-700">{printFor.mode === "email" ? "שליחה במייל" : "הדפסה"} — {printFor.name}</p>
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
              {printFor.mode === "email" ? "יישלחו" : "יודפסו"} <b>{printMatches(printRows()).length}</b> מתוך {printRows().length} רשומות
            </p>
            {printFor.mode === "email" ? (
              <>
                <div className="mt-3">
                  <EmailToInput
                    className="input w-full text-sm"
                    placeholder="כתובת מייל או שם תורם (ריק = אליי)"
                    value={emailTo}
                    onChange={setEmailTo}
                  />
                </div>
                <button
                  className="btn-primary mt-2 w-full"
                  disabled={emailBusy || printMatches(printRows()).length === 0}
                  onClick={() => emailGilyon({ name: printNames(), rows: printRows() })}
                >
                  {emailBusy ? "שולח…" : "✉ שלח"}
                </button>
              </>
            ) : (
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
            )}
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

// Searchable, scrollable replacement for the native select.
function CategoryPicker({
  value,
  onChange,
  items,
}: {
  value: string;
  onChange: (v: string) => void;
  items: { id: string; name: string }[];
}) {
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState("");
  const current = items.find((i) => i.id === value)?.name ?? "כל הקטגוריות";
  const hits = items.filter((i) => i.name.includes(q.trim()));
  const pick = (v: string) => {
    onChange(v);
    setOpen(false);
    setQ("");
  };
  return (
    <div className="relative">
      <button type="button" className="input flex max-w-[16rem] items-center justify-between gap-2 text-right" onClick={() => setOpen((o) => !o)}>
        <span className="truncate">{current}</span>
        <span className="text-xs text-gray-400">▾</span>
      </button>
      {open && (
        <>
          <div className="fixed inset-0 z-40" onClick={() => setOpen(false)} />
          <div className="absolute right-0 z-50 mt-1 w-64 rounded-lg border border-gray-200 bg-white p-2 shadow-xl">
            <input
              autoFocus
              className="input mb-2"
              placeholder="חיפוש…"
              value={q}
              onChange={(e) => setQ(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && hits.length > 0) {
                  e.preventDefault();
                  pick(hits[0].id);
                }
              }}
            />
            <div className="max-h-64 overflow-y-auto overscroll-contain">
              <button type="button" className="block w-full rounded px-3 py-2 text-right text-sm hover:bg-gray-50" onClick={() => pick("")}>
                כל הקטגוריות
              </button>
              {hits.map((i) => (
                <button
                  key={i.id}
                  type="button"
                  className={`block w-full rounded px-3 py-2 text-right text-sm hover:bg-gray-50 ${i.id === value ? "bg-brand-50 font-semibold" : ""}`}
                  onClick={() => pick(i.id)}
                >
                  {i.name}
                </button>
              ))}
              {hits.length === 0 && <p className="px-3 py-2 text-sm text-gray-400">לא נמצא</p>}
            </div>
          </div>
        </>
      )}
    </div>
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
