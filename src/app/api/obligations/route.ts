import { prisma } from "@/lib/prisma";
import { handler, serialize } from "@/lib/api";
import { obligationSchema } from "@/lib/schemas";
import { convertToIls } from "@/lib/currency";

// The mainCategory that groups issues (גליונות). Accept both spellings.
const GILYON_NAMES = ["גיליון", "גליון"];
const UNLIMITED_PAYMENTS = new Set([999, 9999]);

export const GET = handler(async (req) => {
  const { searchParams } = new URL(req.url);
  const kind = searchParams.get("kind"); // 'income' | 'expense'
  const standalone = searchParams.get("standalone"); // 'true' => contactId null
  const contactId = searchParams.get("contactId");
  const uncategorized = searchParams.get("uncategorized"); // 'true' => categoryId null

  const where: Record<string, unknown> = {};
  if (kind) where.kind = kind;
  if (standalone === "true") where.contactId = null;
  if (contactId) where.contactId = Number(contactId);
  if (uncategorized === "true") where.categoryId = null;

  const obligations = await prisma.obligation.findMany({
    where,
    orderBy: { createdAt: "desc" },
    include: {
      category: true,
      contact: true,
      _count: { select: { transactions: true } },
    },
  });
  return serialize(obligations);
});

export const POST = handler(async (req) => {
  const body = await req.json();
  const data = obligationSchema.parse(body);
  const { exchangeRate, amountIls } = await convertToIls(Number(data.recurringAmount), data.currency);

  // An income obligation of a contact in a גליון category also belongs in the
  // תרומות מיוחדות tab — create the linked SpecialDonation alongside it.
  const category = data.categoryId
    ? await prisma.category.findUnique({ where: { id: data.categoryId } })
    : null;
  const isGilyon = !!category && GILYON_NAMES.includes(category.mainCategory);
  const toSpecialDonation = isGilyon && data.kind === "income" && !!data.contactId;

  const obligation = await prisma.$transaction(async (tx) => {
    const created = await tx.obligation.create({
      data: { ...data, exchangeRate, amountIls },
      include: { category: true, contact: true },
    });
    if (toSpecialDonation) {
      // Full committed amount in the obligation's own currency: onetime /
      // installments = the stored amount (installments is already the total);
      // recurring = amount × payments (an ongoing standing order has no fixed
      // total → a single payment).
      const base = Number(data.recurringAmount);
      const amount =
        data.chargeType === "recurring" && !UNLIMITED_PAYMENTS.has(data.numPayments)
          ? base * data.numPayments
          : base;
      await tx.specialDonation.create({
        data: {
          contactId: data.contactId!,
          categoryId: data.categoryId!,
          amount,
          currency: data.currency,
          entryDate: data.startDate,
          note: data.comment ?? null,
          obligationId: created.id,
        },
      });
    }
    return created;
  });
  return serialize(obligation);
});
