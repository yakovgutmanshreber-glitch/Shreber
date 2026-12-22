import { prisma } from "@/lib/prisma";
import { handler, serialize, ApiError } from "@/lib/api";
import { createLinkedObligation } from "@/lib/donation-obligation";

// POST — move a special donation to הכנסות: its obligation (created if missing)
// is detached from the contact (and its transactions too), and the donation row
// is removed so it no longer shows under the contact.
export const POST = handler(async (_req, ctx) => {
  const { id: raw } = await ctx.params;
  const id = Number(raw);
  if (!Number.isInteger(id)) throw new ApiError("מזהה לא תקין", 400);
  const d = await prisma.specialDonation.findUnique({ where: { id } });
  if (!d) throw new ApiError("רשומה לא נמצאה", 404);

  const result = await prisma.$transaction(async (tx) => {
    let oblId = d.obligationId;
    if (oblId == null || !(await tx.obligation.findUnique({ where: { id: oblId } }))) {
      oblId = (await createLinkedObligation(tx, d)).id;
    }
    await tx.obligation.update({ where: { id: oblId }, data: { contactId: null } });
    await tx.transaction.updateMany({ where: { obligationId: oblId }, data: { contactId: null } });
    await tx.specialDonation.deleteMany({ where: { id } });
    return { obligationId: oblId };
  });
  return serialize({ ok: true, ...result });
});
