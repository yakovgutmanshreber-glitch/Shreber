import { prisma } from "@/lib/prisma";
import { ApiError } from "@/lib/api";
import { kesher } from "@/lib/kesher/client";
import { KESHER_OBLIGATION_STATUS_CODE } from "@/lib/constants";
import { KesherConfigError } from "@/lib/kesher/client";
import { SPLIT_PREFIX } from "@/lib/payment-allocation";

const PAID = new Set([0, 4, 11]);
/** A charge from before today (Israel time) has already been transmitted to the card company overnight. */
export function transmittedAlready(d: Date | string): boolean {
  const day = (x: Date) => x.toLocaleDateString("en-CA", { timeZone: "Asia/Jerusalem" });
  return day(new Date(d)) < day(new Date());
}
const ALREADY = /הועבר|הוטס|שודר|נשלח לסליקה|עבר סליקה|transmitted|already/i;

// Deletes an obligation locally. If Kesher owns the hok, cancel it there FIRST
// (status 3) so it stops charging — never leave an orphaned live hok behind.
// Shared by the obligations DELETE route and the תרומות מיוחדות DELETE route.
export async function deleteObligationCascade(
  id: number,
  opts: { kesherCancel?: boolean; removeCard?: boolean; refund?: boolean; cancelCharges?: boolean } = {},
) {
  const { kesherCancel = true, removeCard = false, refund = false, cancelCharges = false } = opts;
  const existing = await prisma.obligation.findUnique({ where: { id } });
  if (!existing) return;

  // Cancelling in Kesher also cancels the obligation's charges there: a charge not
  // yet transmitted is cancelled; one that already went through is refunded (credit)
  // — only when the caller confirmed the refund (?refund=true).
  if (kesherCancel && cancelCharges) {
    const txs = await prisma.transaction.findMany({
      where: { obligationId: id, kesherNumTransaction: { not: null }, statusCode: { in: [...PAID] } },
    });
    if (txs.some((t) => t.comment?.startsWith(SPLIT_PREFIX))) {
      throw new ApiError(
        "בהתחייבות יש חלק מתשלום מפוצל. יש לבטל את העסקה המפוצלת מהשורה שלה, ואז למחוק את ההתחייבות.",
        409,
      );
    }
    for (const t of txs) {
      const num = t.kesherNumTransaction as string;
      let done = false;
      let why = "";
      const past = transmittedAlready(t.transactionDate);
      if (past && !refund) {
        throw new ApiError(
          `עסקה ${num} כבר שודרה לחברת האשראי, ולכן אי אפשר לבטל אותה אלא רק לזכות. אפשר לזכות את הלקוח במקום.`,
          409,
        );
      }
      try {
        if (past) throw new Error("already transmitted");
        const r = await kesher.cancelTranByNumTransaction(num);
        if (r.ok) done = true;
        else {
          // Keep Kesher's own words (and code) so the failure can be diagnosed.
          const raw = JSON.stringify(r.raw ?? {})
            .replace(/"(password|userName|apiKey)"\s*:\s*"[^"]*"/gi, "")
            .slice(0, 300);
          why = r.message ?? `תשובת קשר (קוד ${r.code ?? "ללא"}): ${raw}`;
        }
      } catch (e) {
        why = e instanceof KesherConfigError ? "ביטול לפני שידור דורש מפתח שעדיין לא הוגדר" : e instanceof Error ? e.message : "שגיאה";
      }
      if (!done) {
        if (!refund) {
          // Whatever the reason, offer a refund (it needs no apiKey); the user decides.
          void ALREADY;
          throw new ApiError(`לא ניתן לבטל בקשר את עסקה ${num} (${why}). אפשר לזכות את הלקוח במקום.`, 409);
        }
        const c = await kesher.creditTransaction({ numTransaction: num });
        if (!c.ok) throw new ApiError(`הזיכוי בקשר נכשל: ${c.message ?? "שגיאה"}. ההתחייבות לא נמחקה.`, 502);
      }
      // Remember it is handled in Kesher, so a retry doesn't act on it twice.
      await prisma.transaction.update({ where: { id: t.id }, data: { statusCode: 22 } });
    }
  }

  const ref = existing.kesherObligationReference;
  if (ref && kesherCancel && !["cancelled", "finished"].includes(existing.status)) {
    // Cancel = send only status 3; leave every other field null (unchanged).
    const res = await kesher.updateObligation({
      obligationReference: ref,
      status: String(KESHER_OBLIGATION_STATUS_CODE.cancelled), // 3
    });
    if (!res.ok) {
      throw new ApiError(
        `ביטול ההוראה בקשר נכשל: ${res.message ?? "שגיאה"}. ההתחייבות לא נמחקה כדי למנוע חיוב ממשיך.`,
        502,
      );
    }
  }

  const cardId = existing.creditCardId;
  // Remove the obligation's transactions along with it (they'd otherwise be
  // orphaned by the SetNull relation). Communications cascade automatically.
  await prisma.transaction.deleteMany({ where: { obligationId: id } });
  await prisma.obligation.delete({ where: { id } });
  // Keep תרומות מיוחדות in sync: the donation linked to this obligation goes too.
  await prisma.specialDonation.deleteMany({ where: { obligationId: id } });

  // Optionally remove the linked card — only if no OTHER obligation still uses it.
  if (removeCard && cardId) {
    const stillUsed = await prisma.obligation.count({ where: { creditCardId: cardId } });
    if (stillUsed === 0) {
      await prisma.creditCard.delete({ where: { id: cardId } }).catch(() => {});
    }
  }
}
