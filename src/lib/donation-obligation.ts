import type { Prisma } from "@prisma/client";
import { convertToIls } from "@/lib/currency";

type Donation = {
  id: number;
  contactId: number;
  categoryId: number;
  amount: unknown; // Decimal | number
  currency: number;
  entryDate: Date;
  occasion: string | null;
  note: string | null;
};

// A תרומה מיוחדת always has a matching Obligation, so it shows up under the
// contact's card ("in his name") whatever the נכנס-לגיליון / התחייב-לשלם ticks are.
export async function createLinkedObligation(tx: Prisma.TransactionClient, d: Donation) {
  const amount = Number(d.amount);
  const fx = await convertToIls(amount, d.currency);
  const obligation = await tx.obligation.create({
    data: {
      kind: "income",
      contactId: d.contactId,
      categoryId: d.categoryId, // the גליון
      chargeType: "onetime",
      recurringAmount: amount,
      numPayments: 1,
      currency: d.currency,
      exchangeRate: fx.exchangeRate,
      amountIls: fx.amountIls,
      startDate: d.entryDate ?? new Date(),
      status: "active",
      paymentMethod: "cash",
      comment: `מתרומה מיוחדת${d.occasion ? " — לרגל " + d.occasion : ""}`,
    },
  });
  await tx.specialDonation.update({ where: { id: d.id }, data: { obligationId: obligation.id } });
  return obligation;
}

// After a donation is edited, mirror the shared fields onto its obligation.
// Obligations owned by Kesher (a live hok) are left alone — Kesher can't change them.
export async function syncObligationFromDonation(tx: Prisma.TransactionClient, d: Donation & { obligationId: number | null }) {
  if (!d.obligationId) return;
  const existing = await tx.obligation.findUnique({ where: { id: d.obligationId } });
  if (!existing || existing.kesherObligationReference) return;
  const amount = Number(d.amount);
  const fx = await convertToIls(amount, d.currency);
  await tx.obligation.update({
    where: { id: d.obligationId },
    data: {
      contactId: d.contactId,
      categoryId: d.categoryId,
      recurringAmount: amount,
      currency: d.currency,
      exchangeRate: fx.exchangeRate,
      amountIls: fx.amountIls,
      startDate: d.entryDate,
    },
  });
}
