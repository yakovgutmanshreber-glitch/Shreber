import { z } from "zod";

// "קבלה על שם אחר": the receipt Kesher issues takes the customer details sent
// with the charge (name + ת.ז.). When the donor wants the receipt in someone
// else's name we send THAT name/ID instead of the contact's.
export const receiptNameFields = {
  receiptName: z.string().trim().max(120).optional().nullable(),
  receiptTz: z.string().trim().max(20).optional().nullable(),
};

type Customer = { firstName?: string; lastName?: string; tz?: string };

/** Overrides the customer's name / ת.ז. with the receipt recipient, if one was given. */
export function applyReceiptName<T extends Customer>(
  customer: T,
  r: { receiptName?: string | null; receiptTz?: string | null },
): T {
  const name = r.receiptName?.trim();
  if (!name) return customer;
  const [first, ...rest] = name.split(/\s+/);
  return {
    ...customer,
    firstName: first,
    lastName: rest.length ? rest.join(" ") : undefined,
    tz: r.receiptTz?.trim() || undefined, // never leave the contact's own ת.ז. on someone else's receipt
  };
}
