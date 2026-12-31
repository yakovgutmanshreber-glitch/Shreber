import { prisma } from "@/lib/prisma";
import { handler, serialize, ApiError } from "@/lib/api";
import { transactionSchema } from "@/lib/schemas";
import { kesher, KesherConfigError } from "@/lib/kesher/client";
import { SPLIT_PREFIX } from "@/lib/payment-allocation";
import { transmittedAlready } from "@/lib/obligation-delete";
import { convertToIls } from "@/lib/currency";
import { syncDonationFromObligation } from "@/lib/donation-obligation";

async function getId(ctx: { params: Promise<Record<string, string>> }) {
  const { id } = await ctx.params;
  const n = Number(id);
  if (!Number.isInteger(n)) throw new ApiError("מזהה לא תקין", 400);
  return n;
}

export const PATCH = handler(async (req, ctx) => {
  const id = await getId(ctx);
  const body = await req.json();
  const data = transactionSchema.partial().parse(body);
  const before = await prisma.transaction.findUnique({
    where: { id },
    select: { categoryId: true, obligationId: true, amount: true, currency: true, transactionDate: true, source: true },
  });
  // The ₪ value follows the amount / currency / DATE of the transaction (that day's rate for a past date).
  // Kesher-sourced rows keep what Kesher reported.
  let fx: { exchangeRate: number | null; amountIls: number | null } | undefined;
  if (before && before.source !== "api" && (data.amount !== undefined || data.currency !== undefined || data.transactionDate !== undefined)) {
    fx = await convertToIls(
      Number(data.amount ?? before.amount),
      data.currency ?? before.currency,
      data.transactionDate ?? before.transactionDate,
    );
  }
  const transaction = await prisma.transaction.update({
    where: { id },
    data: fx ? { ...data, exchangeRate: fx.exchangeRate, amountIls: fx.amountIls } : data,
    include: { obligation: true, contact: true },
  });
  // A category picked on the transaction itself: when it is the ONLY charge of its obligation, the
  // obligation follows (and the תרומות לפי קטגוריה row with it). With several charges the obligation keeps its own.
  if (data.categoryId !== undefined && before && data.categoryId !== before.categoryId && before.obligationId) {
    const count = await prisma.transaction.count({ where: { obligationId: before.obligationId } });
    if (count === 1) {
      await prisma.obligation.update({ where: { id: before.obligationId }, data: { categoryId: data.categoryId ?? null } });
      await prisma.$transaction((tx) => syncDonationFromObligation(tx, before.obligationId!));
    }
  }
  return serialize(transaction);
});

// DELETE /api/transactions/[id]
//  - A transaction charged through Kesher is cancelled there first (before it is
//    transmitted). If Kesher refuses because it already passed, answer 409 so the
//    UI can offer a refund; ?refund=1 credits it instead. ?localOnly=1 skips Kesher.
export const DELETE = handler(async (req, ctx) => {
  const id = await getId(ctx);
  const url = new URL(req.url);
  const refund = url.searchParams.get("refund") === "1";
  const localOnly = url.searchParams.get("localOnly") === "1";
  const picked = await prisma.transaction.findUnique({ where: { id } });
  if (!picked) throw new ApiError("עסקה לא נמצאה", 404);

  // A payment that was split over several debts is one Kesher transaction: acting
  // on any part acts on the whole (after the user confirms the total).
  let siblings = [picked];
  if (picked.comment?.startsWith(SPLIT_PREFIX)) {
    siblings = await prisma.transaction.findMany({ where: { comment: picked.comment } });
    if (url.searchParams.get("splitConfirm") !== "1") {
      const total = siblings.reduce((sum, t) => sum + Number(t.amountIls ?? t.amount), 0);
      throw new ApiError(
        `זו עסקה מפוצלת: הלקוח שילם בקשר ${Math.round(total * 100) / 100} ₪ בעסקה אחת שחולקה ל-${siblings.length} חלקים. הפעולה תבטל או תזכה את כל הסכום, ותמחק את כל החלקים והחובות יחזרו להיות פתוחים.`,
        409,
      );
    }
  }
  const tx = siblings.find((t) => t.kesherNumTransaction) ?? picked;

  const inKesher =
    !localOnly && tx.source === "api" && !!tx.kesherNumTransaction && tx.statusCode !== 22; // 22 = already refunded/cancelled marker
  if (inKesher) {
    const num = tx.kesherNumTransaction as string;
    if (refund) {
      const r = await kesher.creditTransaction({ numTransaction: num });
      if (!r.ok) throw new ApiError(`הזיכוי בקשר נכשל: ${r.message ?? "שגיאה"}. העסקה לא נמחקה.`, 502);
    } else if (transmittedAlready(tx.transactionDate)) {
      // Charged on an earlier day → already transmitted: only a refund is possible.
      throw new ApiError(
        "העסקה כבר שודרה לחברת האשראי, ולכן אי אפשר לבטל אותה אלא רק לזכות. אפשר לזכות את הלקוח במקום.",
        409,
      );
    } else {
      let r;
      try {
        r = await kesher.cancelTranByNumTransaction(num);
      } catch (e) {
        // No cancel apiKey yet: a refund (credit) needs none, so offer it instead.
        if (e instanceof KesherConfigError) {
          throw new ApiError(
            "ביטול לפני שידור דורש מפתח apiKey שעדיין לא הוגדר. אפשר לזכות את הלקוח במקום (זיכוי מלא).",
            409,
          );
        }
        throw e;
      }
      if (!r.ok) {
        const raw = JSON.stringify(r.raw ?? {}).replace(/"(password|userName)"\s*:\s*"[^"]*"/gi, "").slice(0, 300);
        const why = r.message ?? `תשובת קשר (קוד ${r.code ?? "ללא"}): ${raw}`;
        // Offer a refund only when Kesher says the charge already went through.
        if (/הועבר|הוטס|שודר|נשלח לסליקה|עבר סליקה|transmitted|already/i.test(why)) {
          throw new ApiError(`לא ניתן לבטל בקשר (${why}). אפשר לזכות את הלקוח במקום.`, 409);
        }
        throw new ApiError(`הביטול בקשר נכשל: ${why}. העסקה לא נמחקה. ייתכן שמפתח ה-apiKey לביטול (KESHER_CANCEL_API_KEY) שגוי או חסר.`, 502);
      }
    }
  }
  const ids = siblings.map((t) => t.id);
  const oblIds = [...new Set(siblings.map((t) => t.obligationId).filter((x): x is number => x != null))];
  await prisma.transaction.deleteMany({ where: { id: { in: ids } } });
  if (siblings.length > 1) {
    // Drop the leftover "received from Kesher" row if it is now empty.
    for (const oid of oblIds) {
      const o = await prisma.obligation.findUnique({ where: { id: oid }, select: { comment: true, categoryId: true } });
      if (o && !o.categoryId && String(o.comment ?? "").startsWith("התקבל מקשר")) {
        if ((await prisma.transaction.count({ where: { obligationId: oid } })) === 0) {
          await prisma.obligation.delete({ where: { id: oid } }).catch(() => {});
        }
      }
    }
  }
  return { ok: true };
});
