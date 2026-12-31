import { prisma } from "@/lib/prisma";
import { handler, serialize } from "@/lib/api";

const OK = new Set([0, 4, 11, 22]);

// GET /api/special-donations/candidates — income obligations of contacts that have no row in
// תרומות לפי קטגוריה yet (for the "choose and copy" screen).
export const GET = handler(async () => {
  const have = new Set(
    (await prisma.specialDonation.findMany({ where: { obligationId: { not: null } }, select: { obligationId: true } })).map(
      (d) => d.obligationId,
    ),
  );
  const obls = await prisma.obligation.findMany({
    where: { kind: "income", contactId: { not: null }, status: { not: "cancelled" } },
    orderBy: { startDate: "desc" },
    include: {
      contact: { select: { firstName: true, lastName: true } },
      category: { select: { id: true, category: true, mainCategory: true, scopes: true } },
      transactions: { select: { amount: true, statusCode: true, transactionType: true, chargeOptionType: true } },
    },
  });
  const rows = obls
    .filter((o) => !have.has(o.id))
    .map((o) => {
      const paid = o.transactions
        .filter((t) => t.transactionType === "debit" && (t.statusCode != null ? OK.has(t.statusCode) : ["cash", "check", "bank"].includes(t.chargeOptionType)))
        .reduce((s, t) => s + Number(t.amount), 0);
      const isDonationCat =
        !!o.category && (["גיליון", "גליון"].includes(o.category.mainCategory) || (o.category.scopes ?? []).includes("donations"));
      return {
        id: o.id,
        name: [o.contact?.firstName, o.contact?.lastName].filter(Boolean).join(" "),
        category: o.category ? `${o.category.mainCategory} › ${o.category.category}` : null,
        isDonationCat,
        amount: Number(o.recurringAmount),
        currency: o.currency,
        paid,
        date: o.startDate,
        reference: o.kesherObligationReference,
      };
    });
  return serialize(rows);
});
