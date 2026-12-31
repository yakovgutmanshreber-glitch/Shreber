import { prisma } from "@/lib/prisma";
import { handler } from "@/lib/api";
import { syncDonationFromObligation } from "@/lib/donation-obligation";

// POST /api/special-donations/sync — backfill: every income obligation of a contact whose category is a
// donation category but has no row in תרומות לפי קטגוריה gets one. Never removes or edits existing rows.
export const POST = handler(async () => {
  const missing = await prisma.obligation.findMany({
    where: {
      kind: "income",
      contactId: { not: null },
      categoryId: { not: null },
      status: { not: "cancelled" },
      category: { OR: [{ mainCategory: { in: ["גיליון", "גליון"] } }, { scopes: { has: "donations" } }] },
    },
    select: { id: true },
  });
  const have = new Set(
    (await prisma.specialDonation.findMany({ where: { obligationId: { not: null } }, select: { obligationId: true } })).map(
      (d) => d.obligationId,
    ),
  );
  const todo = missing.filter((o) => !have.has(o.id));
  let created = 0;
  for (const o of todo) {
    const r = await prisma.$transaction((tx) => syncDonationFromObligation(tx, o.id));
    if (r === "created") created++;
  }
  return { checked: todo.length, created };
}, { admin: true });
