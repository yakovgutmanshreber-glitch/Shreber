import { prisma } from "@/lib/prisma";
import { handler, serialize, ApiError } from "@/lib/api";
import { SPLIT_PREFIX } from "@/lib/payment-allocation";
import { syncDonationFromObligation } from "@/lib/donation-obligation";
import { z } from "zod";

// POST /api/transactions/[id]/split { amount, categoryId }
// One payment that belongs to two categories: the original keeps the remainder (its own obligation /
// category); the chosen amount moves to a new finished obligation under the other category. Both rows are
// tagged like every split payment ("חלק מעסקת קשר …"), so cancelling / refunding acts on the whole payment.
const schema = z.object({ amount: z.coerce.number().positive(), categoryId: z.coerce.number().int().positive() });

export const POST = handler(async (req, ctx) => {
  const { id } = await ctx.params;
  const txId = Number(id);
  const { amount, categoryId } = schema.parse(await req.json());
  const tx = await prisma.transaction.findUnique({ where: { id: txId }, include: { obligation: true } });
  if (!tx) throw new ApiError("עסקה לא נמצאה", 404);
  if (tx.comment?.startsWith(SPLIT_PREFIX)) throw new ApiError("העסקה כבר מפוצלת", 400);
  const total = Number(tx.amount);
  const part = Math.round(amount * 100) / 100;
  if (!(part > 0) || part >= total) throw new ApiError(`הסכום לחלק השני חייב להיות קטן מ-${total} וגדול מאפס`, 400);
  const cat = await prisma.category.findUnique({ where: { id: categoryId } });
  if (!cat) throw new ApiError("קטגוריה לא נמצאה", 404);

  const rest = Math.round((total - part) * 100) / 100;
  const ratio = tx.amountIls != null && total > 0 ? Number(tx.amountIls) / total : 1;
  const ilsOf = (x: number) => (tx.amountIls != null ? Math.round(x * ratio * 100) / 100 : null);
  const note = `${SPLIT_PREFIX} ${tx.kesherNumTransaction ?? `#${tx.id}`} (סה"כ ${total})`;
  const o = tx.obligation;

  await prisma.$transaction(async (db) => {
    const holder = await db.obligation.create({
      data: {
        kind: tx.kind,
        contactId: tx.contactId,
        categoryId,
        chargeType: "onetime",
        recurringAmount: part,
        currency: tx.currency,
        numPayments: 1,
        startDate: tx.transactionDate,
        status: "finished",
        paymentMethod: o?.paymentMethod ?? tx.chargeOptionType,
        payerName: tx.payerName ?? o?.payerName ?? null,
        payerPhone: tx.payerPhone ?? o?.payerPhone ?? null,
        comment: `חלק מעסקה מפוצלת (${cat.category})`,
      },
    });
    await syncDonationFromObligation(db, holder.id); // a donation-category part appears in the donations tab too
    await db.transaction.update({
      where: { id: tx.id },
      data: { amount: rest, amountIls: ilsOf(rest), comment: note },
    });
    await db.transaction.create({
      data: {
        obligationId: holder.id,
        contactId: tx.contactId,
        categoryId,
        source: tx.source,
        kesherObligationReference: tx.kesherObligationReference,
        amount: part,
        currency: tx.currency,
        exchangeRate: tx.exchangeRate,
        amountIls: ilsOf(part),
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
      },
    });
  });
  return serialize({ ok: true, rest, part });
}, { admin: true });
