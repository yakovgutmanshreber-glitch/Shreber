import { prisma } from "@/lib/prisma";
import { obligationFigures, type BalanceTx } from "@/lib/obligation-balance";

export const SPLIT_PREFIX = "חלק מעסקת קשר";
const PAID = new Set([0, 4, 11, 22]);

/**
 * A payment that arrived straight from Kesher (the webhook made a category-less
 * "shell" obligation for it) is applied to the contact's open debts, oldest
 * first: each debt is covered fully before the next one is touched. Whatever is
 * left over stays as its own paid row (the shell). The Kesher transaction itself
 * is kept (moved to the first debt, with its amount reduced to that part); the
 * other parts are local rows, so the contact's total still equals what was paid.
 *
 * Debts = the contact's one-time, manual (no Kesher reference), not-cancelled ₪
 * obligations that still have a balance. Never throws — a webhook must not fail.
 */
export interface OpenDebt {
  id: number;
  balance: number; // ₪, as it stands now
  label: string;
  createdAt: Date;
}

/** The contact's open debts (see above), oldest first. */
export async function openDebts(contactId: number, excludeId?: number): Promise<OpenDebt[]> {
  const candidates = await prisma.obligation.findMany({
    where: {
      contactId,
      ...(excludeId ? { id: { not: excludeId } } : {}),
      chargeType: "onetime",
      currency: 1,
      kesherObligationReference: null,
      status: { notIn: ["cancelled"] },
    },
    include: {
      category: { select: { category: true } },
      transactions: { select: { amount: true, currency: true, amountIls: true, statusCode: true } },
    },
    orderBy: { createdAt: "asc" },
  });
  const out: OpenDebt[] = [];
  for (const d of candidates) {
    const fig = obligationFigures(
      {
        recurringAmount: Number(d.recurringAmount),
        currency: d.currency,
        exchangeRate: d.exchangeRate as unknown as number | null,
        amountIls: d.amountIls as unknown as number | null,
      },
      d.transactions as unknown as BalanceTx[],
    );
    const bal = Math.round(fig.balanceIls * 100) / 100;
    if (bal > 0) out.push({ id: d.id, balance: bal, label: d.category?.category ?? d.comment ?? `התחייבות ${d.id}`, createdAt: d.createdAt });
  }
  return out;
}

export async function allocateKesherPayment(txId: number, priorityId?: number): Promise<void> {
  try {
    const tx = await prisma.transaction.findUnique({ where: { id: txId }, include: { obligation: true } });
    const shell = tx?.obligation;
    if (!tx || !shell) return;
    if (tx.transactionType !== "debit" || tx.currency !== 1) return;
    if (tx.statusCode == null || !PAID.has(tx.statusCode)) return;
    if (tx.comment?.startsWith(SPLIT_PREFIX)) return;
    if (shell.categoryId || !String(shell.comment ?? "").startsWith("התקבל מקשר") || !shell.contactId) return;
    if (!tx.kesherNumTransaction) return;
    const total = Number(tx.amountIls ?? tx.amount);
    if (!(total > 0)) return;

    let debts = await openDebts(shell.contactId, shell.id);
    if (priorityId) {
      // The chosen debt is covered first, the rest follow oldest-first.
      debts = [...debts.filter((d) => d.id === priorityId), ...debts.filter((d) => d.id !== priorityId)];
    }

    let left = total;
    const parts: { obligationId: number; amount: number }[] = [];
    for (const d of debts) {
      if (left <= 0.004) break;
      const apply = Math.min(d.balance, left);
      parts.push({ obligationId: d.id, amount: Math.round(apply * 100) / 100 });
      left = Math.round((left - apply) * 100) / 100;
    }
    if (parts.length === 0) return;

    const note = `${SPLIT_PREFIX} ${tx.kesherNumTransaction} (סה"כ ${total})`;
    const [first, ...rest] = parts;
    // The Kesher transaction moves to the oldest debt, reduced to that part.
    await prisma.transaction.update({
      where: { id: tx.id },
      data: {
        obligationId: first.obligationId,
        amount: first.amount,
        amountIls: first.amount,
        comment: note,
        kesherObligationReference: tx.kesherObligationReference,
      },
    });
    const clone = (obligationId: number, amount: number) => ({
      obligationId,
      contactId: tx.contactId,
      source: tx.source,
      kesherObligationReference: tx.kesherObligationReference,
      amount,
      currency: 1,
      exchangeRate: 1,
      amountIls: amount,
      transactionDate: tx.transactionDate,
      transactionType: tx.transactionType,
      chargeOptionType: tx.chargeOptionType,
      statusCode: tx.statusCode,
      statusText: tx.statusText,
      cardLast4: tx.cardLast4,
      cardExpiry: tx.cardExpiry,
      payerName: tx.payerName,
      payerPhone: tx.payerPhone,
      comment: note,
      kind: tx.kind,
    });
    for (const p of rest) await prisma.transaction.create({ data: clone(p.obligationId, p.amount) });

    if (left > 0.004) {
      // More than all the debts: the remainder stays as its own paid row.
      await prisma.transaction.create({ data: clone(shell.id, left) });
      await prisma.obligation.update({ where: { id: shell.id }, data: { recurringAmount: left } });
    } else if ((await prisma.transaction.count({ where: { obligationId: shell.id } })) === 0) {
      await prisma.obligation.delete({ where: { id: shell.id } }).catch(() => {});
    }
  } catch (e) {
    console.error("allocateKesherPayment failed", e);
  }
}

/** All the rows of one payment (the Kesher transaction + the local parts). */
export async function paymentGroup(txId: number) {
  const picked = await prisma.transaction.findUnique({ where: { id: txId } });
  if (!picked) return null;
  const rows = picked.comment?.startsWith(SPLIT_PREFIX)
    ? await prisma.transaction.findMany({ where: { comment: picked.comment } })
    : [picked];
  const kesherTx = rows.find((t) => t.kesherNumTransaction) ?? null;
  const total = rows.reduce((sum, t) => sum + Number(t.amountIls ?? t.amount), 0);
  return { rows, kesherTx, total: Math.round(total * 100) / 100 };
}

/**
 * Manual re-assignment: put the payment back together, then cover the chosen
 * debt first (the rest follow oldest-first). Returns an error message or null.
 */
export async function reassignPayment(txId: number, targetId: number): Promise<string | null> {
  const g = await paymentGroup(txId);
  if (!g || !g.kesherTx) return "זו לא עסקה שהגיעה מקשר";
  const k = g.kesherTx;
  if (k.transactionType !== "debit" || k.currency !== 1) return "אפשר לשנות שיוך רק לתשלום בשקלים";
  if (k.statusCode == null || !PAID.has(k.statusCode)) return "העסקה לא עברה בהצלחה";
  const contactId = k.contactId ?? g.rows.find((r) => r.contactId)?.contactId ?? null;
  if (!contactId) return "העסקה לא משויכת לאיש קשר";

  // A holder ("shell") for the payment: reuse the one a leftover sits on, or make one.
  let shellId: number | null = null;
  for (const r of g.rows) {
    if (!r.obligationId) continue;
    const o = await prisma.obligation.findUnique({ where: { id: r.obligationId } });
    if (o && !o.categoryId && String(o.comment ?? "").startsWith("התקבל מקשר")) {
      shellId = o.id;
      break;
    }
  }
  const debtsNow = await openDebts(contactId);
  const own = new Map<number, number>();
  for (const r of g.rows) if (r.obligationId && r.obligationId !== shellId) own.set(r.obligationId, (own.get(r.obligationId) ?? 0) + Number(r.amountIls ?? r.amount));
  const eligible = new Set<number>([...debtsNow.map((d) => d.id), ...own.keys()]);
  if (!eligible.has(targetId)) return "החוב שנבחר אינו פתוח";

  if (!shellId) {
    const shell = await prisma.obligation.create({
      data: {
        kind: k.kind,
        contactId,
        kesherObligationReference: k.kesherObligationReference,
        chargeType: "onetime",
        recurringAmount: g.total,
        currency: 1,
        numPayments: 1,
        startDate: k.transactionDate,
        status: "finished",
        paymentMethod: k.chargeOptionType,
        payerName: k.payerName,
        payerPhone: k.payerPhone,
        comment: "התקבל מקשר (Webhook)",
      },
    });
    shellId = shell.id;
  }
  // Put the payment back together on the holder…
  await prisma.transaction.deleteMany({ where: { id: { in: g.rows.filter((r) => r.id !== k.id).map((r) => r.id) } } });
  await prisma.transaction.update({
    where: { id: k.id },
    data: { obligationId: shellId, amount: g.total, amountIls: g.total, comment: null },
  });
  await prisma.obligation.update({ where: { id: shellId }, data: { recurringAmount: g.total } });
  // …and split it again, this time with the chosen debt first.
  await allocateKesherPayment(k.id, targetId);
  return null;
}

/**
 * A standalone (הכנסות) record that has just been linked to a contact: instead of staying a NEW
 * obligation, its paid transactions are applied to the contact's open debts — the chosen debt first,
 * then oldest-first. Whatever is left over stays on the record. Returns how much was applied (₪).
 */
export async function applyShellToDebts(
  shellId: number,
  contactId: number,
  priorityId?: number,
  opts: { force?: boolean } = {},
): Promise<number> {
  const shell = await prisma.obligation.findUnique({ where: { id: shellId }, include: { transactions: true } });
  if (!shell || shell.contactId !== contactId) throw new Error("ההתחייבות לא משויכת לאיש הקשר");
  if (!opts.force && shell.status !== "finished" && (shell.kesherObligationReference || shell.chargeType !== "onetime"))
    throw new Error("אפשר להוריד מחוב רק התחייבות שהסתיימה, או הכנסה חד-פעמית שאינה הוראת קבע");
  let debts = await openDebts(contactId, shellId);
  if (priorityId) debts = [...debts.filter((d) => d.id === priorityId), ...debts.filter((d) => d.id !== priorityId)];
  const bal = new Map(debts.map((d) => [d.id, d.balance]));
  let applied = 0;
  for (const tx of shell.transactions) {
    if (tx.transactionType !== "debit" || tx.currency !== 1) continue;
    if (tx.statusCode != null && !PAID.has(tx.statusCode)) continue;
    const total = Number(tx.amountIls ?? tx.amount);
    let left = total;
    const parts: { id: number; amount: number }[] = [];
    for (const d of debts) {
      if (left <= 0.004) break;
      const room = bal.get(d.id) ?? 0;
      if (room <= 0.004) continue;
      const a = Math.round(Math.min(room, left) * 100) / 100;
      parts.push({ id: d.id, amount: a });
      bal.set(d.id, Math.round((room - a) * 100) / 100);
      left = Math.round((left - a) * 100) / 100;
    }
    if (parts.length === 0) continue;
    const clone = (obligationId: number, amount: number) => ({
      obligationId,
      contactId,
      source: tx.source,
      kesherObligationReference: tx.kesherObligationReference,
      amount,
      currency: 1,
      exchangeRate: 1,
      amountIls: amount,
      transactionDate: tx.transactionDate,
      transactionType: tx.transactionType,
      chargeOptionType: tx.chargeOptionType,
      statusCode: tx.statusCode,
      statusText: tx.statusText,
      cardLast4: tx.cardLast4,
      cardExpiry: tx.cardExpiry,
      payerName: tx.payerName,
      payerPhone: tx.payerPhone,
      comment: tx.comment,
      kind: tx.kind,
    });
    const [first, ...rest] = parts;
    await prisma.transaction.update({
      where: { id: tx.id },
      data: { obligationId: first.id, contactId, amount: first.amount, amountIls: first.amount },
    });
    for (const p of rest) await prisma.transaction.create({ data: clone(p.id, p.amount) });
    if (left > 0.004) await prisma.transaction.create({ data: clone(shellId, left) });
    applied += total - left;
  }
  const remaining = await prisma.transaction.findMany({ where: { obligationId: shellId } });
  if (remaining.length === 0) {
    await prisma.obligation.delete({ where: { id: shellId } }).catch(() => {});
  } else {
    const sum = remaining.reduce((s, t) => s + Number(t.amountIls ?? t.amount), 0);
    await prisma.obligation.update({ where: { id: shellId }, data: { recurringAmount: sum, currency: 1, amountIls: sum, exchangeRate: 1 } });
  }
  return Math.round(applied * 100) / 100;
}
