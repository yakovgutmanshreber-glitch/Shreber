import { prisma } from "@/lib/prisma";
import { ApiError } from "@/lib/api";
import { kesher } from "@/lib/kesher/client";
import { KESHER_OBLIGATION_STATUS_CODE } from "@/lib/constants";

// Deletes an obligation locally. If Kesher owns the hok, cancel it there FIRST
// (status 3) so it stops charging — never leave an orphaned live hok behind.
// Shared by the obligations DELETE route and the תרומות מיוחדות DELETE route.
export async function deleteObligationCascade(
  id: number,
  opts: { kesherCancel?: boolean; removeCard?: boolean } = {},
) {
  const { kesherCancel = true, removeCard = false } = opts;
  const existing = await prisma.obligation.findUnique({ where: { id } });
  if (!existing) return;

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
  // A תרומה מיוחדת linked to this obligation is no longer "converted".
  await prisma.specialDonation.updateMany({ where: { obligationId: id }, data: { obligationId: null } });

  // Optionally remove the linked card — only if no OTHER obligation still uses it.
  if (removeCard && cardId) {
    const stillUsed = await prisma.obligation.count({ where: { creditCardId: cardId } });
    if (stillUsed === 0) {
      await prisma.creditCard.delete({ where: { id: cardId } }).catch(() => {});
    }
  }
}
