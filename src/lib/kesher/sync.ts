// ---------------------------------------------------------------------------
// On-demand import ("get the transactions") from Kesher into our DB.
//
// Uses GetAllTransForCompany (read-only report). The webhook remains the
// PRIMARY real-time sync; this importer is for backfills / manual pulls.
//
// The report returns records with Hebrew-text Currency/ChargeOptionType/
// TransactionType and a numeric StatusCode — mapped here to our enums.
// ---------------------------------------------------------------------------

import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { kesher } from "./client";
import { methodFromText, methodFromCode } from "./charge-method";
import { openDebts } from "@/lib/payment-allocation";

function s(v: unknown): string | undefined {
  if (v === undefined || v === null || v === "") return undefined;
  return String(v);
}

export function currencyToCode(v: unknown): number {
  const t = String(v ?? "").trim();
  const l = t.toLowerCase();
  // Canadian dollar first (so "cad"/"c$" isn't caught by the USD "$"/"dollar" rule).
  if (t === "124" || l.includes("cad") || l.includes("קנד") || l.includes("c$")) return 124;
  if (t === "2" || t === "840" || t.includes("דולר") || l.includes("usd") || l.includes("dollar") || t.includes("$")) return 2;
  if (t === "826" || t.includes("שטרלינג") || t.includes("ליש") || l.includes("gbp") || t.includes("£")) return 826;
  if (t === "978" || t.includes("אירו") || t.includes("יורו") || l.includes("eur") || t.includes("€")) return 978;
  return 1; // שקל / default
}

function chargeOptionToEnum(v: unknown): "credit" | "bank" | "cash" | "check" | "bit" {
  return methodFromText(v) ?? "credit"; // אשראי / default
}

/**
 * Payment method of a Kesher report row. Reads the label (Hebrew or English) from the usual fields;
 * when Kesher gives none we can read and the row has NO card number, it is not a card payment → bank
 * (instead of defaulting everything to credit).
 */
function methodOfRow(r: Record<string, unknown>): "credit" | "bank" | "cash" | "check" | "bit" {
  const co = r.ChargeOption && typeof r.ChargeOption === "object" ? (r.ChargeOption as Record<string, unknown>) : null;
  const candidates: unknown[] = [
    r.ChargeOptionType,
    r.ChargeOptionName,
    r.PaymentMethod,
    r.PaymentType,
    r.PaymentMethodName,
    co?.Name,
    co?.Description,
  ];
  for (const c of candidates) {
    if (c == null || typeof c === "object") continue;
    const m = /^\d+$/.test(String(c).trim()) ? methodFromCode(c) : methodFromText(c);
    if (m) return m;
  }
  if (co?.Type != null) {
    const m = methodFromCode(co.Type);
    if (m) return m;
  }
  const hasCard = String(r.NumCard ?? "").replace(/\D/g, "").length >= 4 || String(r.Token ?? "").length > 0;
  return hasCard ? "credit" : "bank";
}

function transactionTypeToEnum(v: unknown): "debit" | "credit" {
  const t = String(v ?? "");
  // "עסקת זכות" = credit; "עסקת חובה" = debit
  if (t.includes("זכות") || t.toLowerCase() === "credit") return "credit";
  return "debit";
}

// Transaction status codes that mean the charge went through successfully.
const TX_SUCCESS = new Set([0, 4, 11, 22]);

// Kesher obligation-status integer codes (best-effort; mirror the webhook map).
const OBLIGATION_STATUS_BY_CODE: Record<number, string> = {
  1: "active",
  2: "paused",
  3: "cancelled",
  4: "pending_bank_auth",
  5: "bank_auth_cancelled",
  6: "payment_method_cancelled",
  7: "finished",
  8: "init_error",
};

// Kesher's GetObligations StatusId (verified against live data).
const KESHER_OBLIGATION_STATUS_ID: Record<string, string> = {
  "1": "active", // פעיל
  "2": "cancelled", // מבוטל
  "3": "finished", // הסתיים
};

// Kesher reports a hok's status as a Hebrew string or an integer code. Map it to
// our enum, returning null when unrecognized (so callers can fall back).
function mapKesherObligationStatus(v: unknown): string | null {
  if (v === undefined || v === null || v === "") return null;
  if (typeof v === "number" || /^\d+$/.test(String(v).trim())) {
    return OBLIGATION_STATUS_BY_CODE[Number(v)] ?? null;
  }
  const t = String(v).trim();
  const HE: Record<string, string> = {
    פעיל: "active",
    פעילה: "active",
    מושהה: "paused",
    מבוטל: "cancelled",
    מבוטלת: "cancelled",
    בוטל: "cancelled",
    הסתיים: "finished",
    הסתיימה: "finished",
    הושלם: "finished",
    הושלמה: "finished",
  };
  if (HE[t]) return HE[t];
  const lower = t.toLowerCase();
  return Object.values(OBLIGATION_STATUS_BY_CODE).includes(lower) ? lower : null;
}

// Determine an imported obligation's status: prefer Kesher's own status field,
// otherwise treat a finite-payment hok whose payments are all done as finished.
function deriveObligationStatus(opts: {
  meta?: Record<string, unknown> | null;
  numPayments: number;
  paidCount: number;
}): string {
  // GetObligations returns StatusId (1=פעיל, 2=מבוטל, 3=הסתיים) and a Hebrew
  // Status label. Prefer StatusId (authoritative), then the label.
  if (opts.meta) {
    const id = opts.meta.StatusId != null ? String(opts.meta.StatusId).trim() : "";
    if (KESHER_OBLIGATION_STATUS_ID[id]) return KESHER_OBLIGATION_STATUS_ID[id];
    const heb = mapKesherObligationStatus(opts.meta.Status ?? opts.meta.StatusName);
    if (heb) return heb;
  }
  if (opts.numPayments > 0 && opts.numPayments !== 9999 && opts.paidCount >= opts.numPayments) {
    return "finished";
  }
  return "active";
}

/** Extract the last 4 digits from a masked card number like "458050******8661". */
function last4(v: unknown): string | undefined {
  const digits = String(v ?? "").replace(/[^0-9]/g, "");
  return digits ? digits.slice(-4) : undefined;
}

function firstDoc(v: unknown): { pdf?: string; docNum?: string } {
  const dd = (v as { DocumentDetails?: Array<Record<string, unknown>> })?.DocumentDetails?.[0];
  if (!dd) return {};
  return { pdf: s(dd.PdfLink), docNum: s(dd.DocNumber) };
}

export interface ImportResult {
  fetched: number;
  created: number;
  updated: number;
  contactsCreated: number;
  obligationsCreated: number;
  skipped: number;
  ok: boolean;
  message?: string;
}

/**
 * Import transactions from Kesher for a date range.
 * @param fromDate ISO or yyyy-mm-dd
 * @param toDate   ISO or yyyy-mm-dd
 * @param opts.createContacts  auto-create Contacts from ClientReference (default true)
 * @param opts.createObligations auto-create Obligation shells from ObligationReference (default true)
 */
export async function importTransactions(
  fromDate: string,
  toDate: string,
  opts: { createContacts?: boolean; createObligations?: boolean } = {},
): Promise<ImportResult> {
  const createContacts = opts.createContacts ?? true;
  const createObligations = opts.createObligations ?? true;

  const from = fromDate.length === 10 ? `${fromDate}T00:00:00` : fromDate;
  const to = toDate.length === 10 ? `${toDate}T23:59:59` : toDate;

  const res = await kesher.getAllTransForCompany(from, to);
  if (!res.ok) {
    return { fetched: 0, created: 0, updated: 0, contactsCreated: 0, obligationsCreated: 0, skipped: 0, ok: false, message: res.message ?? "שגיאה בשליפת עסקאות מקשר" };
  }
  const rows = ((res.data as { TransactionResponseData?: Record<string, unknown>[] })?.TransactionResponseData) ?? [];

  const result: ImportResult = {
    fetched: rows.length,
    created: 0,
    updated: 0,
    contactsCreated: 0,
    obligationsCreated: 0,
    skipped: 0,
    ok: true,
  };

  // Cache lookups within this run.
  const contactCache = new Map<string, number>();
  const obligationCache = new Map<string, { id: number; kind: string; contactId: number | null }>();

  for (const r of rows) {
    const numTransaction = s(r.NumTransaction) ?? s(r.Id);
    if (!numTransaction) {
      result.skipped++;
      continue;
    }

    // --- Contact (by ClientReference) ---
    let contactId: number | null = null;
    const clientRef = s(r.ClientReference);
    if (clientRef) {
      if (contactCache.has(clientRef)) {
        contactId = contactCache.get(clientRef)!;
      } else {
        let contact = await prisma.contact.findUnique({ where: { kesherClientRef: clientRef } });
        if (!contact && createContacts) {
          contact = await prisma.contact.create({
            data: {
              firstName: s(r.FirstName) ?? s(r.Name) ?? "לקוח קשר",
              lastName: s(r.LastName),
              phone: s(r.Phone),
              phone2: s(r.Phone2),
              email: s(r.Mail),
              tz: s(r.Tz),
              address: s(r.Address),
              city: s(r.City),
              kesherClientRef: clientRef,
            },
          });
          result.contactsCreated++;
        }
        if (contact) {
          contactId = contact.id;
          contactCache.set(clientRef, contact.id);
        }
      }
    }

    // --- Obligation (by ObligationReference) ---
    let obligationId: number | null = null;
    let kind: "income" | "expense" = "income";
    const oblRef = s(r.ObligationReference);
    // A charge we sent ourselves (already stored locally, linked to an obligation)
    // keeps that obligation — don't spawn a second, category-less shell from
    // Kesher's reference for it.
    const ownTx = await prisma.transaction.findUnique({
      where: { kesherNumTransaction: numTransaction },
      select: { obligationId: true, obligation: { select: { kind: true, contactId: true } } },
    });
    if (ownTx?.obligationId) {
      obligationId = ownTx.obligationId;
      kind = (ownTx.obligation?.kind as "income" | "expense") ?? "income";
      // Give our obligation Kesher's reference (only if it has none and the
      // reference is not used elsewhere).
      if (oblRef && oblRef !== "0") {
        const taken = await prisma.obligation.findUnique({ where: { kesherObligationReference: oblRef }, select: { id: true } });
        if (!taken) {
          await prisma.obligation.updateMany({
            where: { id: ownTx.obligationId, kesherObligationReference: null },
            data: { kesherObligationReference: oblRef },
          });
        }
      }
    } else if (oblRef && oblRef !== "0") {
      if (obligationCache.has(oblRef)) {
        const o = obligationCache.get(oblRef)!;
        obligationId = o.id;
        kind = o.kind as "income" | "expense";
      } else {
        let obl = await prisma.obligation.findUnique({ where: { kesherObligationReference: oblRef } });
        if (!obl && createObligations) {
          obl = await prisma.obligation.create({
            data: {
              kind: "income",
              contactId,
              kesherObligationReference: oblRef,
              recurringAmount: Number(r.Total ?? 0) / 100, // report Total is agorot
              comment: transactionTypeToEnum(r.TransactionType) === "credit" ? "זיכוי מקשר" : undefined,
              numPayments: Number(r.NumPayments ?? 9999),
              startDate: new Date(),
              status: "active",
              paymentMethod: methodOfRow(r),
            },
          });
          result.obligationsCreated++;
        }
        if (obl) {
          obligationId = obl.id;
          kind = obl.kind as "income" | "expense";
          obligationCache.set(oblRef, { id: obl.id, kind: obl.kind, contactId: obl.contactId });
        }
      }
    }

    const doc = firstDoc(r.DocumentsDetails);
    const data = {
      obligationId,
      contactId,
      source: "api" as const,
      kesherNumTransaction: numTransaction,
      kesherObligationReference: s(r.ObligationReference),
      uniqNum: s(r.Uniq),
      amount: Number(r.Total ?? 0) / 100, // report Total is agorot
      currency: currencyToCode(r.Currency),
      transactionDate: r.TranDate ? new Date(String(r.TranDate)) : new Date(),
      transactionType: transactionTypeToEnum(r.TransactionType),
      chargeOptionType: methodOfRow(r),
      statusCode: r.StatusCode !== undefined && r.StatusCode !== null ? Number(r.StatusCode) : null,
      statusText: s(r.Status),
      cardLast4: last4(r.NumCard),
      cardExpiry: s(r.ExpireDate),
      authNum: s(r.OKNum),
      receiptDocNumber: doc.docNum ?? s(r.DocNumber),
      receiptLink: doc.pdf,
      payerName:
        [s(r.FirstName), s(r.LastName)].filter(Boolean).join(" ").trim() ||
        s(r.ReceiptName) ||
        s(r.Name),
      payerPhone: s(r.Phone) || s(r.Phone2),
      projectName: s(r.ProjectName),
      kind,
    };

    const existing = await prisma.transaction.findUnique({
      where: { kesherNumTransaction: numTransaction },
    });
    if (existing) {
      await prisma.transaction.update({ where: { id: existing.id }, data });
      result.updated++;
    } else {
      await prisma.transaction.create({ data });
      result.created++;
    }
  }

  return result;
}

// ---------------------------------------------------------------------------
// Adopt an obligation that already exists in Kesher (created there before this
// system): given its אסמכתא (ObligationReference) or a card Token, import the
// obligation + ALL its past transactions, linked to a contact. Once adopted,
// the webhook auto-attaches every future payment (the reference is tracked).
// ---------------------------------------------------------------------------

export interface AdoptResult {
  ok: boolean;
  message?: string;
  reference?: string;
  obligationId?: number;
  obligationCreated?: boolean;
  fetched?: number;
  created?: number;
  updated?: number;
  cardSaved?: boolean;
}

export async function adoptKesherObligation(opts: {
  refOrToken: string;
  contactId?: number | null;
  kind?: "income" | "expense";
  categoryId?: number | null;
}): Promise<AdoptResult> {
  const input = opts.refOrToken.trim().replace(/\s/g, "");
  if (!input) return { ok: false, message: "יש להזין אסמכתא או טוקן" };

  // Pull history YEAR BY YEAR, in parallel (one big multi-year call makes
  // Kesher hang; sequential yearly calls are too slow).
  const now = new Date();
  const years: { from: string; to: string }[] = [];
  for (let year = now.getFullYear(); year >= now.getFullYear() - 6; year--) {
    years.push({
      from: `${year}-01-01T00:00:00`,
      to: year === now.getFullYear() ? now.toISOString().slice(0, 19) : `${year}-12-31T23:59:59`,
    });
  }
  const reps = await Promise.all(
    years.map((y) =>
      kesher.getAllTransForCompany(y.from, y.to).catch(() => ({ ok: false as const, data: undefined })),
    ),
  );
  const rows: Record<string, unknown>[] = [];
  const seen = new Set<string>();
  let anyOk = false;
  for (const rep of reps) {
    if (!rep.ok) continue;
    anyOk = true;
    const chunk =
      ((rep.data as { TransactionResponseData?: Record<string, unknown>[] })
        ?.TransactionResponseData) ?? [];
    for (const r of chunk) {
      const key = String(r.NumTransaction ?? r.Id ?? "");
      if (key && seen.has(key)) continue;
      if (key) seen.add(key);
      rows.push(r);
    }
  }
  if (!anyOk) return { ok: false, message: "שליפת העסקאות מקשר נכשלה" };

  // Tokens are long digit strings (16-17); references are short (~6).
  const isToken = input.length >= 12;
  let ref: string | undefined = isToken ? undefined : input;
  let matched = rows.filter((r) =>
    isToken ? s(r.Token) === input : s(r.ObligationReference) === input,
  );
  if (isToken) {
    ref = matched.map((r) => s(r.ObligationReference)).find((x) => x && x !== "0");
  }
  // With a resolved reference, take the obligation's complete history.
  if (ref) matched = rows.filter((r) => s(r.ObligationReference) === ref);

  if (matched.length === 0) {
    return { ok: false, message: "לא נמצאו עסקאות בקשר עבור האסמכתא/הטוקן שהוזנו" };
  }
  if (!ref) {
    return {
      ok: false,
      message: "נמצאו עסקאות לטוקן זה אך ללא אסמכתת הוראת קבע — לא ניתן לקשר מעקב אוטומטי",
    };
  }

  // Newest first for deriving obligation details.
  matched.sort((a, b) => String(b.TranDate ?? "").localeCompare(String(a.TranDate ?? "")));
  const latest = matched[0];

  // Resolve the contact: explicit > by ClientReference from the rows.
  let contactId = opts.contactId ?? null;
  if (!contactId) {
    const clientRef = matched.map((r) => s(r.ClientReference)).find(Boolean);
    if (clientRef) {
      const c = await prisma.contact.findUnique({ where: { kesherClientRef: clientRef } });
      contactId = c?.id ?? null;
    }
  }

  // Obligation meta from Kesher's standing-order list (best effort).
  let meta: Record<string, unknown> | null = null;
  try {
    const oblRes = await kesher.getObligations("01.01.2019", `${now.getFullYear()}.12.31`, ref);
    const raw = (oblRes.data as Record<string, unknown>)?.Obligation;
    const arr = Array.isArray(raw) ? raw : raw ? [raw] : [];
    meta =
      (arr.find((o) => s((o as Record<string, unknown>).Reference) === ref) as
        | Record<string, unknown>
        | undefined) ?? null;
  } catch {
    /* fall back to transaction-derived values */
  }

  // Find or create the local obligation for this reference.
  let obligation = await prisma.obligation.findUnique({
    where: { kesherObligationReference: ref },
  });
  let obligationCreated = false;
  // Prefer the actual charged amount (ground truth) over GetObligations meta,
  // whose Sum units proved unreliable.
  const recurringAmount = Number(latest.Total ?? 0) / 100 || Number(meta?.Sum ?? 0); // report Total = agorot; meta Sum = shekels
  const numPayments = Number(meta?.NumPayments ?? 9999) || 9999;
  const chargeDay = meta?.Day ? Number(meta.Day) : new Date(String(latest.TranDate)).getDate();
  const paidCount = matched.filter(
    (r) => r.StatusCode != null && TX_SUCCESS.has(Number(r.StatusCode)),
  ).length;
  const obligationStatus = deriveObligationStatus({ meta, numPayments, paidCount });
  if (!obligation) {
    obligation = await prisma.obligation.create({
      data: {
        kind: opts.kind ?? "income",
        contactId,
        categoryId: opts.categoryId ?? null,
        kesherObligationReference: ref,
        chargeType: "recurring",
        recurringAmount,
        numPayments,
        chargeDay,
        startDate: new Date(
          String(matched[matched.length - 1].TranDate ?? now.toISOString()),
        ),
        status: obligationStatus,
        paymentMethod: methodOfRow(latest),
        comment: `יובא מקשר (אסמכתא ${ref})`,
      },
    });
    obligationCreated = true;
  } else if (obligation.status !== obligationStatus) {
    // Re-importing: refresh the status from Kesher (source of truth).
    obligation = await prisma.obligation.update({
      where: { id: obligation.id },
      data: { status: obligationStatus, ...(contactId && !obligation.contactId ? { contactId } : {}) },
    });
  } else if (contactId && !obligation.contactId) {
    obligation = await prisma.obligation.update({
      where: { id: obligation.id },
      data: { contactId },
    });
  }
  const linkContactId = obligation.contactId ?? contactId;

  // Adopt the hok's CREDIT CARD too: the charge rows carry the card Token (that's
  // how token-based adopt matches). Save it as a CreditCard for the contact and
  // link it to the obligation, so future charges/edits can reference a saved card.
  let cardSaved = false;
  const cardToken =
    (isToken ? input : undefined) ??
    matched.map((r) => s(r.Token)).find((t) => !!t && /^\d{12,}$/.test(t));
  if (
    cardToken &&
    linkContactId &&
    methodOfRow(latest) === "credit"
  ) {
    let card = await prisma.creditCard.findFirst({
      where: { contactId: linkContactId, token: cardToken },
    });
    if (!card) {
      const count = await prisma.creditCard.count({ where: { contactId: linkContactId } });
      card = await prisma.creditCard.create({
        data: {
          contactId: linkContactId,
          token: cardToken,
          last4: last4(latest.NumCard),
          expiry: s(latest.ExpireDate),
          brand: s(latest.CreditCardCompany) ?? s(latest.Brand),
          holderName: s(latest.CardName) ?? s(latest.Name),
          isDefault: count === 0,
        },
      });
      cardSaved = true;
    }
    if (obligation.creditCardId !== card.id) {
      obligation = await prisma.obligation.update({
        where: { id: obligation.id },
        data: { creditCardId: card.id },
      });
    }
  }

  // Import every transaction of the obligation (idempotent by NumTransaction).
  let created = 0;
  let updated = 0;
  for (const r of matched) {
    const numTransaction = s(r.NumTransaction) ?? s(r.Id);
    if (!numTransaction) continue;
    const doc = firstDoc(r.DocumentsDetails);
    const data = {
      obligationId: obligation.id,
      contactId: linkContactId,
      source: "api" as const,
      kesherNumTransaction: numTransaction,
      uniqNum: s(r.Uniq),
      amount: Number(r.Total ?? 0) / 100, // report Total is agorot
      currency: currencyToCode(r.Currency),
      transactionDate: r.TranDate ? new Date(String(r.TranDate)) : new Date(),
      transactionType: transactionTypeToEnum(r.TransactionType),
      chargeOptionType: methodOfRow(r),
      statusCode:
        r.StatusCode !== undefined && r.StatusCode !== null ? Number(r.StatusCode) : null,
      statusText: s(r.Status),
      cardLast4: last4(r.NumCard),
      cardExpiry: s(r.ExpireDate),
      authNum: s(r.OKNum),
      receiptDocNumber: doc.docNum ?? s(r.DocNumber),
      receiptLink: doc.pdf,
      kind: obligation.kind as "income" | "expense",
    };
    const existing = await prisma.transaction.findUnique({
      where: { kesherNumTransaction: numTransaction },
    });
    if (existing) {
      await prisma.transaction.update({ where: { id: existing.id }, data });
      updated++;
    } else {
      await prisma.transaction.create({ data });
      created++;
    }
  }

  return {
    ok: true,
    reference: ref,
    obligationId: obligation.id,
    obligationCreated,
    fetched: matched.length,
    created,
    updated,
    cardSaved,
  };
}

// ---------------------------------------------------------------------------
// Import ONLY the credit-card token behind an אסמכתא / token — no obligation,
// no transactions. Saves the card on the contact so it can fund future charges.
// ---------------------------------------------------------------------------
export interface CardImportResult {
  ok: boolean;
  message?: string;
  cardSaved: boolean;
  alreadyExists?: boolean;
  last4?: string | null;
  brand?: string | null;
  reference?: string;
}

export async function importCardFromKesher(opts: {
  refOrToken: string;
  contactId: number;
}): Promise<CardImportResult> {
  const input = opts.refOrToken.trim().replace(/\s/g, "");
  if (!input) return { ok: false, cardSaved: false, message: "יש להזין אסמכתא או טוקן" };
  const contactId = opts.contactId;

  const now = new Date();
  const years: { from: string; to: string }[] = [];
  for (let year = now.getFullYear(); year >= now.getFullYear() - 6; year--) {
    years.push({
      from: `${year}-01-01T00:00:00`,
      to: year === now.getFullYear() ? now.toISOString().slice(0, 19) : `${year}-12-31T23:59:59`,
    });
  }
  const reps = await Promise.all(
    years.map((y) =>
      kesher.getAllTransForCompany(y.from, y.to).catch(() => ({ ok: false as const, data: undefined })),
    ),
  );
  const rows: Record<string, unknown>[] = [];
  const seen = new Set<string>();
  let anyOk = false;
  for (const rep of reps) {
    if (!rep.ok) continue;
    anyOk = true;
    const chunk =
      ((rep.data as { TransactionResponseData?: Record<string, unknown>[] })
        ?.TransactionResponseData) ?? [];
    for (const r of chunk) {
      const key = String(r.NumTransaction ?? r.Id ?? "");
      if (key && seen.has(key)) continue;
      if (key) seen.add(key);
      rows.push(r);
    }
  }
  if (!anyOk) return { ok: false, cardSaved: false, message: "שליפת העסקאות מקשר נכשלה" };

  const isToken = input.length >= 12;
  let ref: string | undefined = isToken ? undefined : input;
  let matched = rows.filter((r) =>
    isToken ? s(r.Token) === input : s(r.ObligationReference) === input,
  );
  if (isToken) ref = matched.map((r) => s(r.ObligationReference)).find((x) => x && x !== "0");
  if (ref) matched = rows.filter((r) => s(r.ObligationReference) === ref);
  if (matched.length === 0) {
    return { ok: false, cardSaved: false, message: "לא נמצאו עסקאות בקשר עבור האסמכתא/הטוקן שהוזנו" };
  }

  matched.sort((a, b) => String(b.TranDate ?? "").localeCompare(String(a.TranDate ?? "")));
  const validToken = (r: Record<string, unknown>) => {
    const t = s(r.Token);
    return t && /^\d{12,}$/.test(t) ? t : undefined;
  };
  const cardRow =
    matched.find((r) => validToken(r) && methodOfRow(r) === "credit") ??
    matched.find((r) => validToken(r));
  const token = cardRow ? validToken(cardRow) : undefined;
  if (!token || !cardRow) {
    return {
      ok: false,
      cardSaved: false,
      reference: ref,
      message: "לא נמצא טוקן כרטיס אשראי בעסקאות של אסמכתא זו (ייתכן שהחיוב אינו באשראי)",
    };
  }

  const existing = await prisma.creditCard.findFirst({ where: { contactId, token } });
  if (existing) {
    return {
      ok: true,
      cardSaved: false,
      alreadyExists: true,
      reference: ref,
      last4: existing.last4,
      brand: existing.brand,
      message: "הכרטיס כבר קיים אצל איש קשר זה",
    };
  }
  const count = await prisma.creditCard.count({ where: { contactId } });
  const card = await prisma.creditCard.create({
    data: {
      contactId,
      token,
      last4: last4(cardRow.NumCard),
      expiry: s(cardRow.ExpireDate),
      brand: s(cardRow.CreditCardCompany) ?? s(cardRow.Brand),
      holderName: s(cardRow.CardName) ?? s(cardRow.Name),
      isDefault: count === 0,
    },
  });
  return { ok: true, cardSaved: true, reference: ref, last4: card.last4, brand: card.brand };
}

// ---------------------------------------------------------------------------
// BULK adopt: given rows of {phone, reference} (from a Kesher Excel), match each
// phone to an existing Contact and import that reference's obligation + all its
// transactions. Fetches the whole company's transactions ONCE (year-by-year,
// parallel) and processes every reference against that dataset.
// ---------------------------------------------------------------------------

/** Normalize a phone to its national digits (drop +972 / leading 0 / punctuation). */
function normPhone(v: unknown): string {
  const d = String(v ?? "").replace(/\D/g, "");
  return d.replace(/^972/, "").replace(/^0/, "");
}

export interface BulkAdoptResult {
  ok: boolean;
  message?: string;
  totalRows: number;
  matched: number; // rows where a contact was found AND the ref had data
  obligationsAdopted: number;
  transactionsImported: number;
  noContact: number; // phone didn't match any contact
  noData: number; // reference had no transactions in Kesher
  details: { phone: string; reference: string; contact?: string; status: string }[];
}

// Fetch the whole company's transactions once (year-by-year, in parallel) and
// group them by ObligationReference. Shared by every bulk-adopt variant.
async function fetchKesherTxByReference(): Promise<{
  ok: boolean;
  byRef: Map<string, Record<string, unknown>[]>;
}> {
  const now = new Date();
  const years: { from: string; to: string }[] = [];
  for (let year = now.getFullYear(); year >= now.getFullYear() - 6; year--) {
    years.push({
      from: `${year}-01-01T00:00:00`,
      to: year === now.getFullYear() ? now.toISOString().slice(0, 19) : `${year}-12-31T23:59:59`,
    });
  }
  const reps = await Promise.all(
    years.map((y) =>
      kesher.getAllTransForCompany(y.from, y.to).catch(() => ({ ok: false as const, data: undefined })),
    ),
  );
  const seen = new Set<string>();
  const byRef = new Map<string, Record<string, unknown>[]>();
  let anyOk = false;
  for (const rep of reps) {
    if (!rep.ok) continue;
    anyOk = true;
    const chunk =
      ((rep.data as { TransactionResponseData?: Record<string, unknown>[] })
        ?.TransactionResponseData) ?? [];
    for (const r of chunk) {
      const key = String(r.NumTransaction ?? r.Id ?? "");
      if (key && seen.has(key)) continue;
      if (key) seen.add(key);
      const ref = s(r.ObligationReference);
      if (ref && ref !== "0") {
        if (!byRef.has(ref)) byRef.set(ref, []);
        byRef.get(ref)!.push(r);
      }
    }
  }
  return { ok: anyOk, byRef };
}

// Fetch the whole company's standing-order (hok) list once, keyed by Reference.
// Used to fill in details for hoks that exist in Kesher but have no charges yet.
async function fetchKesherObligationMeta(): Promise<Map<string, Record<string, unknown>>> {
  const map = new Map<string, Record<string, unknown>>();
  try {
    const now = new Date();
    const res = await kesher.getObligations("01.01.2015", `${now.getFullYear() + 1}.12.31`);
    const raw = (res.data as Record<string, unknown>)?.Obligation;
    const arr = Array.isArray(raw) ? raw : raw ? [raw] : [];
    for (const o of arr) {
      const ref = s((o as Record<string, unknown>).Reference);
      if (ref && !map.has(ref)) map.set(ref, o as Record<string, unknown>);
    }
  } catch {
    /* meta is best-effort */
  }
  return map;
}

export async function bulkAdoptByPhone(
  input: { phone: string; reference: string; category?: string }[],
  opts: { applyToDebts?: boolean } = {},
): Promise<BulkAdoptResult> {
  const empty: BulkAdoptResult = {
    ok: false,
    totalRows: input.length,
    matched: 0,
    obligationsAdopted: 0,
    transactionsImported: 0,
    noContact: 0,
    noData: 0,
    details: [],
  };

  const now = new Date();
  const { ok: anyOk, byRef } = await fetchKesherTxByReference();
  if (!anyOk) return { ...empty, message: "שליפת העסקאות מקשר נכשלה" };

  // Build a phone -> contactId lookup from existing contacts.
  const contacts = await prisma.contact.findMany({ select: { id: true, phone: true, phone2: true } });
  const phoneMap = new Map<string, number>();
  for (const c of contacts) {
    for (const p of [c.phone, c.phone2]) {
      const n = normPhone(p);
      if (n && !phoneMap.has(n)) phoneMap.set(n, c.id);
    }
  }

  // Optional per-row category (from a קטגוריה column) — resolved/created once.
  const catCache = new Map<string, number>();
  async function resolveCategory(name?: string): Promise<number | undefined> {
    const key = (name ?? "").trim();
    if (!key) return undefined;
    const cached = catCache.get(key);
    if (cached) return cached;
    let cat = await prisma.category.findFirst({ where: { category: key } });
    if (!cat) cat = await prisma.category.create({ data: { mainCategory: key, category: key, defaultPrice: 0 } });
    catCache.set(key, cat.id);
    return cat.id;
  }

  const result: BulkAdoptResult = { ...empty, ok: true };

  const rows = input
    .map((r) => ({
      phone: String(r.phone ?? "").trim(),
      reference: String(r.reference ?? "").trim(),
      category: r.category,
    }))
    .filter((r) => r.phone && r.reference);

  // --- Preload existing obligations + transactions + cards (batch) ----------
  const refs = [...new Set(rows.map((r) => r.reference))];
  const oblByRef = new Map<
    string,
    { id: number; contactId: number | null; categoryId: number | null; creditCardId: number | null }
  >();
  for (const o of await prisma.obligation.findMany({
    where: { kesherObligationReference: { in: refs } },
    select: { id: true, contactId: true, categoryId: true, creditCardId: true, kesherObligationReference: true },
  })) {
    if (o.kesherObligationReference)
      oblByRef.set(o.kesherObligationReference, {
        id: o.id,
        contactId: o.contactId,
        categoryId: o.categoryId,
        creditCardId: o.creditCardId,
      });
  }
  const allNums: string[] = [];
  for (const ref of refs)
    for (const t of byRef.get(ref) ?? []) {
      const n = s(t.NumTransaction) ?? s(t.Id);
      if (n) allNums.push(n);
    }
  const txSeen = new Set<string>();
  if (allNums.length) {
    for (const t of await prisma.transaction.findMany({
      where: { kesherNumTransaction: { in: allNums } },
      select: { kesherNumTransaction: true },
    }))
      if (t.kesherNumTransaction) txSeen.add(t.kesherNumTransaction);
  }
  const contactIds = [
    ...new Set(rows.map((r) => phoneMap.get(normPhone(r.phone))).filter((x): x is number => x != null)),
  ];
  const cardKey = (cid: number, token: string) => `${cid}:${token}`;
  const cardSeen = new Set<string>();
  const cardCount = new Map<number, number>();
  if (contactIds.length) {
    for (const c of await prisma.creditCard.findMany({
      where: { contactId: { in: contactIds } },
      select: { contactId: true, token: true },
    })) {
      cardSeen.add(cardKey(c.contactId, c.token));
      cardCount.set(c.contactId, (cardCount.get(c.contactId) ?? 0) + 1);
    }
  }

  // --- Resolve each row; collect NEW obligations for one batch insert -------
  type Work = {
    ref: string;
    phone: string;
    contactId: number;
    categoryId?: number;
    latest: Record<string, unknown>;
    matched: Record<string, unknown>[];
  };
  const work: Work[] = [];
  const toCreate: Prisma.ObligationCreateManyInput[] = [];
  // A single paid ₪ payment of a contact who has open debts is taken OFF the debt, not added as a new obligation.
  const toApply: { phone: string; ref: string; contactId: number; r: Record<string, unknown> }[] = [];
  const debtBal = new Map<number, Map<number, number>>(); // contactId -> debtId -> balance (₪), oldest first
  const PAID_CODES = new Set([0, 4, 11, 22]);
  for (const row of rows) {
    const ref = row.reference;
    const phone = row.phone;
    const contactId = phoneMap.get(normPhone(phone));
    if (!contactId) {
      result.noContact++;
      result.details.push({ phone, reference: ref, status: "לא נמצא איש קשר לפי טלפון" });
      continue;
    }
    const matched = (byRef.get(ref) ?? []).slice();
    if (matched.length === 0) {
      result.noData++;
      result.details.push({ phone, reference: ref, status: "אין עסקאות בקשר לאסמכתא זו" });
      continue;
    }
    matched.sort((a, b) => String(b.TranDate ?? "").localeCompare(String(a.TranDate ?? "")));
    const latest = matched[0];
    const categoryId = await resolveCategory(row.category);
    if (
      opts.applyToDebts &&
      !oblByRef.has(ref) &&
      matched.length === 1 &&
      currencyToCode(latest.Currency) === 1 &&
      latest.StatusCode != null &&
      PAID_CODES.has(Number(latest.StatusCode)) &&
      transactionTypeToEnum(latest.TransactionType) === "debit"
    ) {
      if (!debtBal.has(contactId)) {
        debtBal.set(contactId, new Map((await openDebts(contactId)).map((d) => [d.id, d.balance])));
      }
      const open = [...(debtBal.get(contactId) ?? new Map<number, number>()).values()].some((b) => b > 0.004);
      if (open) {
        toApply.push({ phone, ref, contactId, r: latest });
        continue;
      }
    }
    work.push({ ref, phone, contactId, categoryId, latest, matched });
    if (!oblByRef.has(ref)) {
      toCreate.push({
        kind: "income",
        contactId,
        categoryId,
        kesherObligationReference: ref,
        chargeType: "recurring",
        recurringAmount: Number(latest.Total ?? 0) / 100,
        numPayments: 9999,
        chargeDay: new Date(String(latest.TranDate)).getDate() || 1,
        startDate: new Date(String(matched[matched.length - 1].TranDate ?? now.toISOString())),
        status: "active",
        paymentMethod: methodOfRow(latest),
        comment: `יובא מקשר (אסמכתא ${ref})`,
      });
      // Placeholder so a repeated ref isn't queued twice.
      oblByRef.set(ref, { id: 0, contactId, categoryId: categoryId ?? null, creditCardId: null });
      result.obligationsAdopted++;
    }
  }

  // --- Insert all NEW obligations in ONE batch, then re-read their ids -------
  if (toCreate.length) {
    await prisma.obligation.createMany({ data: toCreate, skipDuplicates: true });
    oblByRef.clear();
    for (const o of await prisma.obligation.findMany({
      where: { kesherObligationReference: { in: refs } },
      select: { id: true, contactId: true, categoryId: true, creditCardId: true, kesherObligationReference: true },
    })) {
      if (o.kesherObligationReference)
        oblByRef.set(o.kesherObligationReference, {
          id: o.id,
          contactId: o.contactId,
          categoryId: o.categoryId,
          creditCardId: o.creditCardId,
        });
    }
  }

  // --- Patch existing obligations that need a contact / category (few) ------
  for (const w of work) {
    const obl = oblByRef.get(w.ref);
    if (!obl || !obl.id) continue;
    const patch: { contactId?: number; categoryId?: number } = {};
    if (!obl.contactId) patch.contactId = w.contactId;
    if (w.categoryId && obl.categoryId !== w.categoryId) patch.categoryId = w.categoryId;
    if (Object.keys(patch).length) await prisma.obligation.update({ where: { id: obl.id }, data: patch });
  }

  // --- Batch-create new cards (saved to the contact) ------------------------
  const newCards: Prisma.CreditCardCreateManyInput[] = [];
  for (const w of work) {
    const token = s(w.latest.Token);
    if (
      token &&
      /^\d{12,}$/.test(token) &&
      methodOfRow(w.latest) === "credit" &&
      !cardSeen.has(cardKey(w.contactId, token))
    ) {
      cardSeen.add(cardKey(w.contactId, token));
      const count = cardCount.get(w.contactId) ?? 0;
      cardCount.set(w.contactId, count + 1);
      newCards.push({
        contactId: w.contactId,
        token,
        last4: last4(w.latest.NumCard),
        expiry: s(w.latest.ExpireDate),
        brand: s(w.latest.CreditCardCompany) ?? s(w.latest.Brand),
        holderName: s(w.latest.CardName) ?? s(w.latest.Name),
        isDefault: count === 0,
      });
    }
  }
  if (newCards.length) await prisma.creditCard.createMany({ data: newCards });

  // --- Batch-insert new transactions ----------------------------------------
  const newTx: Prisma.TransactionCreateManyInput[] = [];
  for (const w of work) {
    const obl = oblByRef.get(w.ref);
    if (!obl || !obl.id) continue;
    for (const r of w.matched) {
      const numTransaction = s(r.NumTransaction) ?? s(r.Id);
      if (!numTransaction || txSeen.has(numTransaction)) continue;
      txSeen.add(numTransaction);
      const doc = firstDoc(r.DocumentsDetails);
      newTx.push({
        obligationId: obl.id,
        contactId: w.contactId,
        source: "api",
        kesherNumTransaction: numTransaction,
        uniqNum: s(r.Uniq),
        amount: Number(r.Total ?? 0) / 100,
        currency: currencyToCode(r.Currency),
        transactionDate: r.TranDate ? new Date(String(r.TranDate)) : new Date(),
        transactionType: transactionTypeToEnum(r.TransactionType),
        chargeOptionType: methodOfRow(r),
        statusCode: r.StatusCode !== undefined && r.StatusCode !== null ? Number(r.StatusCode) : null,
        statusText: s(r.Status),
        cardLast4: last4(r.NumCard),
        cardExpiry: s(r.ExpireDate),
        authNum: s(r.OKNum),
        receiptDocNumber: doc.docNum ?? s(r.DocNumber),
        receiptLink: doc.pdf,
        kind: "income",
      });
      result.transactionsImported++;
    }
    result.matched++;
    result.details.push({ phone: w.phone, reference: w.ref, status: `יובאו ${w.matched.length} עסקאות` });
  }
  if (newTx.length) await prisma.transaction.createMany({ data: newTx, skipDuplicates: true });

  // --- Single payments applied to the contact's open debts ---------------------
  for (const a of toApply) {
    const r = a.r;
    const numTransaction = s(r.NumTransaction) ?? s(r.Id);
    if (!numTransaction || txSeen.has(numTransaction)) {
      result.details.push({ phone: a.phone, reference: a.ref, status: "העסקה כבר קיימת במערכת" });
      continue;
    }
    txSeen.add(numTransaction);
    const total = Number(r.Total ?? 0) / 100;
    const bal = debtBal.get(a.contactId)!;
    const doc = firstDoc(r.DocumentsDetails);
    const note = `חלק מעסקת קשר ${numTransaction} (סה"כ ${total})`;
    const base = (obligationId: number, amount: number, withNum: boolean): Prisma.TransactionUncheckedCreateInput => ({
      obligationId,
      contactId: a.contactId,
      source: "api",
      kesherNumTransaction: withNum ? numTransaction : null,
      kesherObligationReference: a.ref,
      uniqNum: withNum ? s(r.Uniq) : null,
      amount,
      amountIls: amount,
      exchangeRate: 1,
      currency: 1,
      transactionDate: r.TranDate ? new Date(String(r.TranDate)) : new Date(),
      transactionType: transactionTypeToEnum(r.TransactionType),
      chargeOptionType: methodOfRow(r),
      statusCode: Number(r.StatusCode),
      statusText: s(r.Status),
      cardLast4: last4(r.NumCard),
      cardExpiry: s(r.ExpireDate),
      authNum: s(r.OKNum),
      receiptDocNumber: doc.docNum ?? s(r.DocNumber),
      receiptLink: doc.pdf,
      comment: note,
      kind: "income",
    });
    let left = total;
    let first = true;
    for (const [debtId, room] of bal) {
      if (left <= 0.004) break;
      if (room <= 0.004) continue;
      const part = Math.round(Math.min(room, left) * 100) / 100;
      await prisma.transaction.create({ data: base(debtId, part, first) });
      first = false;
      bal.set(debtId, Math.round((room - part) * 100) / 100);
      left = Math.round((left - part) * 100) / 100;
    }
    if (left > 0.004) {
      // More than the debts: the remainder is its own paid, one-time obligation.
      const shell = await prisma.obligation.create({
        data: {
          kind: "income",
          contactId: a.contactId,
          kesherObligationReference: first ? a.ref : null,
          chargeType: "onetime",
          recurringAmount: left,
          currency: 1,
          numPayments: 1,
          startDate: r.TranDate ? new Date(String(r.TranDate)) : new Date(),
          status: "finished",
          paymentMethod: methodOfRow(r),
          comment: `יובא מקשר (אסמכתא ${a.ref})`,
        },
      });
      await prisma.transaction.create({ data: base(shell.id, left, first) });
    }
    result.transactionsImported++;
    result.matched++;
    result.details.push({ phone: a.phone, reference: a.ref, status: `הורד מחוב קיים (${total} ₪)` });
  }

  return result;
}

// ---------------------------------------------------------------------------
// BULK adopt (standalone): given rows of {reference, category}, import each
// reference as a STANDALONE income obligation (no contact) under the given
// category (matched by name, created if missing) + all its transactions.
// ---------------------------------------------------------------------------

export interface BulkCategoryResult {
  ok: boolean;
  message?: string;
  totalRows: number;
  matched: number;
  obligationsAdopted: number;
  transactionsImported: number;
  noData: number; // reference had no transactions in Kesher
  noCategory: number; // row was missing a category
  details: { reference: string; category: string; status: string }[];
}

export async function bulkAdoptByCategory(
  input: { reference: string; category: string }[],
): Promise<BulkCategoryResult> {
  const empty: BulkCategoryResult = {
    ok: false,
    totalRows: input.length,
    matched: 0,
    obligationsAdopted: 0,
    transactionsImported: 0,
    noData: 0,
    noCategory: 0,
    details: [],
  };

  const now = new Date();
  const { ok: anyOk, byRef } = await fetchKesherTxByReference();
  if (!anyOk) return { ...empty, message: "שליפת העסקאות מקשר נכשלה" };

  const result: BulkCategoryResult = { ...empty, ok: true };

  // Normalize + dedup rows by reference (last category wins).
  const rows = input
    .map((r) => ({ reference: String(r.reference ?? "").trim(), category: String(r.category ?? "").trim() }))
    .filter((r) => r.reference);

  // --- Resolve every category in ONE batch (create the missing ones) --------
  const catNames = [...new Set(rows.map((r) => r.category).filter(Boolean))];
  const catMap = new Map<string, number>();
  if (catNames.length) {
    for (const c of await prisma.category.findMany({ where: { category: { in: catNames } } })) {
      if (!catMap.has(c.category)) catMap.set(c.category, c.id);
    }
    for (const name of catNames) {
      if (!catMap.has(name)) {
        const c = await prisma.category.create({ data: { mainCategory: name, category: name, defaultPrice: 0 } });
        catMap.set(name, c.id);
      }
    }
  }

  // --- Preload existing obligations + transactions in ONE query each --------
  const refs = [...new Set(rows.map((r) => r.reference))];
  const oblByRef = new Map<string, { id: number; categoryId: number | null; status: string }>();
  for (const o of await prisma.obligation.findMany({
    where: { kesherObligationReference: { in: refs } },
    select: { id: true, categoryId: true, status: true, kesherObligationReference: true },
  })) {
    if (o.kesherObligationReference) {
      oblByRef.set(o.kesherObligationReference, { id: o.id, categoryId: o.categoryId, status: o.status });
    }
  }
  const allNums: string[] = [];
  for (const ref of refs) {
    for (const t of byRef.get(ref) ?? []) {
      const n = s(t.NumTransaction) ?? s(t.Id);
      if (n) allNums.push(n);
    }
  }
  const txSeen = new Set<string>();
  if (allNums.length) {
    for (const t of await prisma.transaction.findMany({
      where: { kesherNumTransaction: { in: allNums } },
      select: { kesherNumTransaction: true },
    })) {
      if (t.kesherNumTransaction) txSeen.add(t.kesherNumTransaction);
    }
  }

  // Kesher's hok list gives each obligation's real status/amount/payments.
  const meta = await fetchKesherObligationMeta();
  const statusFor = (ref: string, paidCount: number, numPayments: number) =>
    deriveObligationStatus({ meta: meta.get(ref) ?? null, numPayments, paidCount });
  const numPaymentsFor = (ref: string) => {
    const n = meta.get(ref)?.NumPayments;
    return n != null && Number(n) > 0 ? Number(n) : 9999;
  };

  // --- Process rows: create obligations as needed, collect NEW transactions -
  const newTx: Prisma.TransactionCreateManyInput[] = [];
  // References that have no transactions yet — imported as empty obligations.
  const emptyRefs: { ref: string; category: string }[] = [];

  for (const row of rows) {
    const { reference: ref, category } = row;
    if (!category) {
      result.noCategory++;
      result.details.push({ reference: ref, category: "", status: "חסרה קטגוריה בשורה" });
      continue;
    }
    const matched = (byRef.get(ref) ?? []).slice();
    if (matched.length === 0) {
      emptyRefs.push({ ref, category });
      continue;
    }
    matched.sort((a, b) => String(b.TranDate ?? "").localeCompare(String(a.TranDate ?? "")));
    const latest = matched[0];
    const categoryId = catMap.get(category)!;
    const paidCount = matched.filter(
      (r) => r.StatusCode != null && TX_SUCCESS.has(Number(r.StatusCode)),
    ).length;
    const numPayments = numPaymentsFor(ref);
    const status = statusFor(ref, paidCount, numPayments);

    let obl = oblByRef.get(ref);
    if (!obl) {
      const created = await prisma.obligation.create({
        data: {
          kind: "income",
          contactId: null,
          categoryId,
          kesherObligationReference: ref,
          chargeType: "recurring",
          recurringAmount: Number(latest.Total ?? 0) / 100,
          currency: currencyToCode(latest.Currency),
          numPayments,
          chargeDay: new Date(String(latest.TranDate)).getDate() || 1,
          startDate: new Date(String(matched[matched.length - 1].TranDate ?? now.toISOString())),
          status,
          paymentMethod: methodOfRow(latest),
          comment: `יובא מקשר (אסמכתא ${ref})`,
        },
        select: { id: true, categoryId: true, status: true },
      });
      obl = created;
      oblByRef.set(ref, created);
      result.obligationsAdopted++;
    } else {
      // Re-import: re-sync category (from the file), status + numPayments (from Kesher).
      await prisma.obligation.update({
        where: { id: obl.id },
        data: { categoryId, status, numPayments },
      });
      obl.categoryId = categoryId;
      obl.status = status;
    }

    let imported = 0;
    for (const r of matched) {
      const numTransaction = s(r.NumTransaction) ?? s(r.Id);
      if (!numTransaction || txSeen.has(numTransaction)) continue;
      txSeen.add(numTransaction);
      const doc = firstDoc(r.DocumentsDetails);
      newTx.push({
        obligationId: obl.id,
        contactId: null,
        source: "api",
        kesherNumTransaction: numTransaction,
        uniqNum: s(r.Uniq),
        amount: Number(r.Total ?? 0) / 100,
        currency: currencyToCode(r.Currency),
        transactionDate: r.TranDate ? new Date(String(r.TranDate)) : new Date(),
        transactionType: transactionTypeToEnum(r.TransactionType),
        chargeOptionType: methodOfRow(r),
        statusCode: r.StatusCode !== undefined && r.StatusCode !== null ? Number(r.StatusCode) : null,
        statusText: s(r.Status),
        cardLast4: last4(r.NumCard),
        cardExpiry: s(r.ExpireDate),
        authNum: s(r.OKNum),
        receiptDocNumber: doc.docNum ?? s(r.DocNumber),
        receiptLink: doc.pdf,
        kind: "income",
      });
      imported++;
    }
    result.transactionsImported += imported;
    result.matched++;
    result.details.push({ reference: ref, category, status: `יובאו ${matched.length} עסקאות` });
  }

  // --- Insert every new transaction in ONE batch ---------------------------
  if (newTx.length) {
    await prisma.transaction.createMany({ data: newTx, skipDuplicates: true });
  }

  // --- References with no charges yet: import as empty obligations ----------
  for (const { ref, category } of emptyRefs) {
    const m = meta.get(ref);
    const numPayments = numPaymentsFor(ref);
    const status = statusFor(ref, 0, numPayments);
    if (oblByRef.has(ref)) {
      const existing = oblByRef.get(ref)!;
      await prisma.obligation.update({
        where: { id: existing.id },
        data: { categoryId: catMap.get(category)!, status, numPayments },
      });
      result.matched++;
      result.details.push({ reference: ref, category, status: "כבר קיימת במערכת" });
      continue;
    }
    const day = m?.Day != null ? Number(m.Day) : NaN;
    const sd = m?.StartDate ? new Date(String(m.StartDate)) : null;
    const created = await prisma.obligation.create({
      data: {
        kind: "income",
        contactId: null,
        categoryId: catMap.get(category)!,
        kesherObligationReference: ref,
        chargeType: "recurring",
        recurringAmount: m ? Number(m.Sum ?? 0) : 0,
        currency: 1,
        numPayments,
        chargeDay: Number.isFinite(day) && day >= 1 && day <= 31 ? day : null,
        startDate: sd && !Number.isNaN(sd.getTime()) ? sd : now,
        status,
        paymentMethod: "credit",
        comment: `יובא מקשר (אסמכתא ${ref}) — ללא עסקאות עדיין`,
      },
      select: { id: true, categoryId: true, status: true },
    });
    oblByRef.set(ref, created);
    result.obligationsAdopted++;
    result.matched++;
    result.details.push({
      reference: ref,
      category,
      status: m ? "יובאה ללא עסקאות (הוראה קיימת בקשר)" : "יובאה ללא עסקאות",
    });
  }

  return result;
}

// ---------------------------------------------------------------------------
// Attach existing Kesher transactions to ONE obligation (manual import from the
// obligation's "+ עסקה" screen). Listing is read-only; attaching upserts the
// transaction by its Kesher number and links it to the obligation.
// ---------------------------------------------------------------------------

export interface KesherTxCandidate {
  numTransaction: string;
  date: string | null;
  amount: number;
  currency: number;
  statusText: string | null;
  passed: boolean;
  name: string | null;
  phone: string | null;
  known: boolean; // already stored here (and not linked to any obligation)
}

const tail7 = (v: unknown) => String(v ?? "").replace(/\D/g, "").slice(-7);

async function fetchKesherRows(from: string, to: string): Promise<{ rows: Record<string, unknown>[]; error?: string }> {
  const f = from.length === 10 ? `${from}T00:00:00` : from;
  const t = to.length === 10 ? `${to}T23:59:59` : to;
  const res = await kesher.getAllTransForCompany(f, t);
  if (!res.ok) return { rows: [], error: res.message ?? "שגיאה בשליפת עסקאות מקשר" };
  const rows = ((res.data as { TransactionResponseData?: Record<string, unknown>[] })?.TransactionResponseData) ?? [];
  return { rows };
}

async function rowsForObligation(obligationId: number, from: string, to: string) {
  const obl = await prisma.obligation.findUnique({
    where: { id: obligationId },
    include: { contact: true },
  });
  if (!obl) return { error: "התחייבות לא נמצאה" as string | undefined, obl: null, rows: [] as Record<string, unknown>[] };
  const { rows, error } = await fetchKesherRows(from, to);
  if (error) return { error, obl, rows: [] as Record<string, unknown>[] };
  const c = obl.contact;
  const phones = c ? [tail7(c.phone), tail7(c.phone2)].filter((p) => p.length >= 7) : [];
  const mine = rows.filter((r) => {
    if (obl.kesherObligationReference && s(r.ObligationReference) === obl.kesherObligationReference) return true;
    if (!c) return true; // standalone: any transaction may belong here — the owner picks
    if (c.kesherClientRef && s(r.ClientReference) === c.kesherClientRef) return true;
    return phones.some((p) => p === tail7(r.Phone) || p === tail7(r.Phone2));
  });
  return { error: undefined as string | undefined, obl, rows: mine };
}

export async function listKesherTransactionsFor(
  obligationId: number,
  from: string,
  to: string,
): Promise<{ ok: boolean; message?: string; items: KesherTxCandidate[] }> {
  const { error, rows } = await rowsForObligation(obligationId, from, to);
  if (error) return { ok: false, message: error, items: [] };
  const nums = rows.map((r) => s(r.NumTransaction) ?? s(r.Id)).filter((x): x is string => !!x);
  const stored = await prisma.transaction.findMany({
    where: { kesherNumTransaction: { in: nums } },
    select: { kesherNumTransaction: true, obligationId: true },
  });
  const byNum = new Map(stored.map((t) => [t.kesherNumTransaction, t.obligationId]));
  const items: KesherTxCandidate[] = [];
  for (const r of rows) {
    const num = s(r.NumTransaction) ?? s(r.Id);
    if (!num) continue;
    const linked = byNum.get(num);
    if (linked === obligationId) continue; // already here
    if (linked != null) continue; // belongs to another obligation
    const code = r.StatusCode != null ? Number(r.StatusCode) : null;
    items.push({
      numTransaction: num,
      date: r.TranDate ? String(r.TranDate) : null,
      amount: Number(r.Total ?? 0) / 100,
      currency: currencyToCode(r.Currency),
      statusText: s(r.Status) ?? null,
      passed: code != null && TX_SUCCESS.has(code),
      name:
        [s(r.FirstName), s(r.LastName)].filter(Boolean).join(" ").trim() || s(r.ReceiptName) || s(r.Name) || null,
      phone: s(r.Phone) ?? s(r.Phone2) ?? null,
      known: byNum.has(num),
    });
  }
  items.sort((a, b) => String(b.date).localeCompare(String(a.date)));
  return { ok: true, items: items.slice(0, 300) };
}

type OblWithContact = NonNullable<Awaited<ReturnType<typeof prisma.obligation.findUnique>>>;

async function attachRow(obl: OblWithContact, r: Record<string, unknown>): Promise<boolean> {
  const num = s(r.NumTransaction) ?? s(r.Id);
  if (!num) return false;
  const existing = await prisma.transaction.findUnique({ where: { kesherNumTransaction: num } });
  if (existing && existing.obligationId != null && existing.obligationId !== obl.id) return false;
  const doc = firstDoc(r.DocumentsDetails);
  const data = {
    obligationId: obl.id,
    contactId: obl.contactId,
    source: "api" as const,
    kesherNumTransaction: num,
    kesherObligationReference: s(r.ObligationReference),
    uniqNum: s(r.Uniq),
    amount: Number(r.Total ?? 0) / 100,
    currency: currencyToCode(r.Currency),
    transactionDate: r.TranDate ? new Date(String(r.TranDate)) : new Date(),
    transactionType: transactionTypeToEnum(r.TransactionType),
    chargeOptionType: methodOfRow(r),
    statusCode: r.StatusCode != null ? Number(r.StatusCode) : null,
    statusText: s(r.Status),
    cardLast4: last4(r.NumCard),
    cardExpiry: s(r.ExpireDate),
    authNum: s(r.OKNum),
    receiptDocNumber: doc.docNum ?? s(r.DocNumber),
    receiptLink: doc.pdf,
    payerName: [s(r.FirstName), s(r.LastName)].filter(Boolean).join(" ").trim() || s(r.ReceiptName) || s(r.Name),
    payerPhone: s(r.Phone) || s(r.Phone2),
    projectName: s(r.ProjectName),
    kind: obl.kind as "income" | "expense",
  };
  if (existing) await prisma.transaction.update({ where: { id: existing.id }, data });
  else await prisma.transaction.create({ data });
  return true;
}

export async function attachKesherTransactions(
  obligationId: number,
  from: string,
  to: string,
  numTransactions: string[],
): Promise<{ ok: boolean; message?: string; attached: number }> {
  const { error, obl, rows } = await rowsForObligation(obligationId, from, to);
  if (error || !obl) return { ok: false, message: error, attached: 0 };
  const want = new Set(numTransactions);
  let attached = 0;
  for (const r of rows) {
    const num = s(r.NumTransaction) ?? s(r.Id);
    if (num && want.has(num) && (await attachRow(obl, r))) attached++;
  }
  return { ok: true, attached };
}

/** Paste an אסמכתא (obligation reference) or a transaction number: every matching Kesher transaction is attached here. */
export async function attachKesherByReference(
  obligationId: number,
  reference: string,
): Promise<{ ok: boolean; message?: string; attached: number }> {
  const ref = reference.trim();
  if (!ref) return { ok: false, message: "יש להזין אסמכתא", attached: 0 };
  const obl = await prisma.obligation.findUnique({ where: { id: obligationId } });
  if (!obl) return { ok: false, message: "התחייבות לא נמצאה", attached: 0 };
  const { rows, error } = await fetchKesherRows("2015-01-01", new Date(Date.now() + 86400000).toISOString().slice(0, 10));
  if (error) return { ok: false, message: error, attached: 0 };
  const matched = rows.filter(
    (r) => s(r.ObligationReference) === ref || s(r.NumTransaction) === ref || s(r.Id) === ref,
  );
  if (!matched.length) return { ok: false, message: "לא נמצאו ב״קשר״ עסקאות עם האסמכתא הזאת", attached: 0 };
  let attached = 0;
  for (const r of matched) if (await attachRow(obl, r)) attached++;
  // Track the reference so future payments of that hok attach here automatically.
  const oRef = s(matched[0].ObligationReference);
  if (oRef && oRef !== "0" && !obl.kesherObligationReference) {
    const taken = await prisma.obligation.findUnique({ where: { kesherObligationReference: oRef }, select: { id: true } });
    if (!taken) await prisma.obligation.update({ where: { id: obl.id }, data: { kesherObligationReference: oRef } });
  }
  if (!attached) return { ok: false, message: "העסקאות שנמצאו כבר שייכות להתחייבות אחרת", attached: 0 };
  return { ok: true, attached };
}
