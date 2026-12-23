import { prisma } from "@/lib/prisma";
import { handler, serialize, ApiError } from "@/lib/api";
import { transactionSchema } from "@/lib/schemas";
import { kesher } from "@/lib/kesher/client";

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
  const transaction = await prisma.transaction.update({
    where: { id },
    data,
    include: { obligation: true, contact: true },
  });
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
  const tx = await prisma.transaction.findUnique({ where: { id } });
  if (!tx) throw new ApiError("עסקה לא נמצאה", 404);

  const inKesher =
    !localOnly && tx.source === "api" && !!tx.kesherNumTransaction && tx.statusCode !== 22; // 22 = already refunded/cancelled marker
  if (inKesher) {
    const num = tx.kesherNumTransaction as string;
    if (refund) {
      const r = await kesher.creditTransaction({ numTransaction: num });
      if (!r.ok) throw new ApiError(`הזיכוי בקשר נכשל: ${r.message ?? "שגיאה"}. העסקה לא נמחקה.`, 502);
    } else {
      const r = await kesher.cancelTranByNumTransaction(num);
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
  await prisma.transaction.delete({ where: { id } });
  return { ok: true };
});
