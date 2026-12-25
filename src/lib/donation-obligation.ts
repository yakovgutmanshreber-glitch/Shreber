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

const GILYON_NAMES = ["גיליון", "גליון"];
const UNLIMITED = new Set([999, 9999]);

type CatLike = { mainCategory: string; scopes: string[] | null } | null | undefined;
export const isDonationCategory = (c: CatLike) =>
  !!c && (GILYON_NAMES.includes(c.mainCategory) || (c.scopes ?? []).includes("donations"));

/**
 * Keep the תרומות מיוחדות row of a contact's income obligation in step with its category:
 *  - category is a special-donations one → make sure a linked donation row exists (create / re-point);
 *  - category is something else → remove the linked donation row.
 * Returns what happened ("created" | "updated" | "removed" | "none").
 */
export async function syncDonationFromObligation(
  tx: Prisma.TransactionClient,
  obligationId: number,
): Promise<"created" | "updated" | "removed" | "none"> {
  const o = await tx.obligation.findUnique({ where: { id: obligationId }, include: { category: true } });
  if (!o) return "none";
  const existing = await tx.specialDonation.findUnique({ where: { obligationId } });
  const eligible = o.kind === "income" && o.contactId != null && isDonationCategory(o.category);
  if (eligible && o.categoryId != null && o.contactId != null) {
    if (existing) {
      if (existing.categoryId === o.categoryId) return "none";
      await tx.specialDonation.update({ where: { id: existing.id }, data: { categoryId: o.categoryId } });
      return "updated";
    }
    const base = Number(o.recurringAmount);
    // Full committed amount: installments already hold the total; a finite hok = amount × payments.
    const amount = o.chargeType === "recurring" && !UNLIMITED.has(o.numPayments) ? base * o.numPayments : base;
    await tx.specialDonation.create({
      data: {
        contactId: o.contactId,
        categoryId: o.categoryId,
        amount,
        currency: o.currency,
        entryDate: o.startDate,
        note: o.comment ?? null,
        obligationId: o.id,
      },
    });
    return "created";
  }
  if (existing) {
    await tx.specialDonation.delete({ where: { id: existing.id } });
    return "removed";
  }
  return "none";
}
