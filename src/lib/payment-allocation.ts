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
export async function allocateKesherPayment(txId: number): Promise<void> {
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

    const candidates = await prisma.obligation.findMany({
      where: {
        contactId: shell.contactId,
        id: { not: shell.id },
        chargeType: "onetime",
        currency: 1,
        kesherObligationReference: null,
        status: { notIn: ["cancelled"] },
      },
      include: { transactions: { select: { amount: true, currency: true, amountIls: true, statusCode: true } } },
      orderBy: { createdAt: "asc" },
    });

    let left = total;
    const parts: { obligationId: number; amount: number }[] = [];
    for (const d of candidates) {
      if (left <= 0.004) break;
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
      if (bal <= 0) continue;
      const apply = Math.min(bal, left);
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
