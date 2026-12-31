import { prisma } from "@/lib/prisma";
import { handler, ApiError } from "@/lib/api";
import { syncDonationFromObligation, isDonationCategory } from "@/lib/donation-obligation";
import { z } from "zod";

// POST /api/special-donations/copy { obligationIds, categoryId? }
// Copies the chosen income obligations into תרומות לפי קטגוריה. An obligation whose category is not a donation
// category needs `categoryId` (a donation category): the obligation is moved to it (and its transactions follow).
const schema = z.object({ obligationIds: z.array(z.number().int()).min(1).max(500), categoryId: z.number().int().optional() });

export const POST = handler(async (req) => {
  const { obligationIds, categoryId } = schema.parse(await req.json());
  let target = null;
  if (categoryId) {
    target = await prisma.category.findUnique({ where: { id: categoryId } });
    if (!target || !isDonationCategory(target)) throw new ApiError("יש לבחור קטגוריה שסומנה לתרומות לפי קטגוריה", 400);
  }
  const obls = await prisma.obligation.findMany({ where: { id: { in: obligationIds } }, include: { category: true } });
  let created = 0;
  const skipped: number[] = [];
  for (const o of obls) {
    if (o.kind !== "income" || o.contactId == null) {
      skipped.push(o.id);
      continue;
    }
    if (!isDonationCategory(o.category)) {
      if (!target) {
        skipped.push(o.id);
        continue;
      }
      await prisma.obligation.update({ where: { id: o.id }, data: { categoryId: target.id } });
      await prisma.transaction.updateMany({ where: { obligationId: o.id }, data: { categoryId: target.id } });
    }
    const r = await prisma.$transaction((tx) => syncDonationFromObligation(tx, o.id));
    if (r === "created") created++;
  }
  return { created, skipped: skipped.length };
}, { admin: true });
