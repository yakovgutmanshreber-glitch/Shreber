import { prisma } from "@/lib/prisma";
import { handler, serialize, ApiError } from "@/lib/api";
import { specialDonationSchema } from "@/lib/schemas";
import { deleteObligationCascade } from "@/lib/obligation-delete";
import { syncObligationFromDonation } from "@/lib/donation-obligation";

async function getId(ctx: { params: Promise<Record<string, string>> }) {
  const { id } = await ctx.params;
  const n = Number(id);
  if (!Number.isInteger(n)) throw new ApiError("מזהה לא תקין", 400);
  return n;
}

export const PATCH = handler(async (req, ctx) => {
  const id = await getId(ctx);
  const body = await req.json();
  const data = specialDonationSchema.partial().parse(body);
  const row = await prisma.$transaction(async (tx) => {
    const updated = await tx.specialDonation.update({
      where: { id },
      data,
      include: { contact: true },
    });
    // Keep the contact's side (the linked obligation) in step with the edit.
    await syncObligationFromDonation(tx, updated);
    return updated;
  });
  return serialize(row);
});

export const DELETE = handler(async (_req, ctx) => {
  const id = await getId(ctx);
  const d = await prisma.specialDonation.findUnique({ where: { id } });
  if (!d) return { ok: true };
  // Keep the contact's side in sync: deleting the donation also deletes the
  // obligation linked to it (and cancels its hok in Kesher). Refuse if the
  // obligation already has transactions, so payment records aren't wiped silently.
  if (d.obligationId) {
    const txCount = await prisma.transaction.count({ where: { obligationId: d.obligationId } });
    if (txCount > 0) {
      throw new ApiError(
        "להתחייבות המקושרת כבר יש עסקאות ולכן לא ניתן למחוק אותה מכאן. יש למחוק אותה מכרטיס איש הקשר.",
        400,
      );
    }
    await deleteObligationCascade(d.obligationId);
  }
  // The obligation delete above already removes the linked donation; deleteMany
  // is a no-op then, and also covers donations that never had an obligation.
  await prisma.specialDonation.deleteMany({ where: { id } });
  return { ok: true };
});
