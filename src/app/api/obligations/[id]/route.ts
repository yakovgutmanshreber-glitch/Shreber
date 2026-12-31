import { prisma } from "@/lib/prisma";
import { syncDonationFromObligation } from "@/lib/donation-obligation";
import { handler, serialize, ApiError } from "@/lib/api";
import { obligationSchema } from "@/lib/schemas";
import { kesher, KesherConfigError, looksLikeCardNumber } from "@/lib/kesher/client";
import { KESHER_OBLIGATION_STATUS_CODE } from "@/lib/constants";
import { convertToIls } from "@/lib/currency";
import { deleteObligationCascade } from "@/lib/obligation-delete";

async function getId(ctx: { params: Promise<Record<string, string>> }) {
  const { id } = await ctx.params;
  const n = Number(id);
  if (!Number.isInteger(n)) throw new ApiError("מזהה לא תקין", 400);
  return n;
}

export const GET = handler(async (_req, ctx) => {
  const id = await getId(ctx);
  const obligation = await prisma.obligation.findUnique({
    where: { id },
    include: {
      category: true,
      contact: true,
      transactions: { orderBy: { transactionDate: "desc" } },
    },
  });
  if (!obligation) throw new ApiError("התחייבות לא נמצאה", 404);
  return serialize(obligation);
});

// PATCH edits an obligation AND mirrors the change into Kesher when Kesher owns
// the hok (it has a kesherObligationReference). We push to Kesher FIRST — if that
// fails we do NOT touch the local row, so the two sides never drift apart.
export const PATCH = handler(async (req, ctx) => {
  const id = await getId(ctx);
  const body = await req.json();
  const data = obligationSchema.partial().parse(body);
  // localOnly:true → save the change in the system only, do NOT touch Kesher.
  const localOnly = body.localOnly === true;

  const existing = await prisma.obligation.findUnique({
    where: { id },
    include: { creditCard: true },
  });
  if (!existing) throw new ApiError("התחייבות לא נמצאה", 404);

  const ref = existing.kesherObligationReference;
  if (ref && !localOnly) {
    // --- detect which Kesher-relevant fields changed ----------------------
    const targetStatus = data.status ?? existing.status;
    const statusChanged = data.status !== undefined && data.status !== existing.status;
    const amountChanged =
      data.recurringAmount !== undefined &&
      Number(data.recurringAmount) !== Number(existing.recurringAmount);
    const dayChanged =
      data.chargeDay !== undefined && data.chargeDay !== existing.chargeDay;
    const dateChanged =
      data.startDate !== undefined &&
      new Date(data.startDate).getTime() !== new Date(existing.startDate).getTime();
    const numPaymentsChanged =
      data.numPayments !== undefined &&
      Number(data.numPayments) !== Number(existing.numPayments);
    const pausedTillChanged =
      data.pausedTill !== undefined &&
      new Date(data.pausedTill ?? 0).getTime() !== new Date(existing.pausedTill ?? 0).getTime();
    const cardChanged =
      data.creditCardId !== undefined && data.creditCardId !== existing.creditCardId;
    // Suspend-until date: send it when pausing; clear it (null) when leaving pause.
    const asIsoDay = (d: unknown) => (d ? new Date(d as string).toISOString().slice(0, 10) : null);
    const pausedTillForKesher: string | null | undefined =
      !statusChanged && !pausedTillChanged
        ? undefined
        : targetStatus === "paused"
          ? asIsoDay(data.pausedTill)
          : null;

    // 1) amount / day / start-date / num-payments / status -> UpdateObligation.
    // Send ONLY the fields that changed; leave the rest null (= unchanged) — e.g.
    // re-sending an old StartDate is rejected by Kesher ("תאריך שגוי").
    if (statusChanged || amountChanged || dayChanged || dateChanged || numPaymentsChanged || pausedTillChanged) {
      const res = await kesher.updateObligation({
        obligationReference: ref,
        sum: amountChanged ? Number(data.recurringAmount) : undefined,
        chargeDay: dayChanged ? (data.chargeDay ?? undefined) : undefined,
        startDate: dateChanged ? String(data.startDate) : undefined,
        numPayments: numPaymentsChanged ? Number(data.numPayments) : undefined,
        status: statusChanged
          ? String(KESHER_OBLIGATION_STATUS_CODE[targetStatus] ?? 1)
          : undefined,
        pausedTill: pausedTillForKesher,
      });
      if (!res.ok) {
        throw new ApiError(
          `עדכון ההוראה בקשר נכשל: ${res.message ?? "שגיאה"}. השינוי לא נשמר כדי לשמור על סנכרון.`,
          502,
        );
      }
    }

    // 2) credit-card swap -> ChangeChargeOptionForObligation (REST, Bearer token).
    if (cardChanged && data.creditCardId) {
      const card = await prisma.creditCard.findUnique({ where: { id: data.creditCardId } });
      if (!card) throw new ApiError("כרטיס לא נמצא", 404);
      if (looksLikeCardNumber(card.token)) {
        throw new ApiError(
          "לכרטיס זה נשמר מספר כרטיס במקום טוקן תקין של קשר, ולכן לא ניתן להחליף אליו. יש למחוק אותו ולהוסיף מחדש דרך 'כרטיסי אשראי' (הכרטיס יאומת ויקבל טוקן).",
          400,
        );
      }
      try {
        const res = await kesher.changeChargeOptionForObligation({
          obligationReference: ref,
          paymentMethod: "credit",
          token: card.token,
          cardExpiry: card.expiry ?? undefined,
          name: card.holderName ?? undefined,
        });
        if (!res.ok) {
          throw new ApiError(
            `החלפת הכרטיס בקשר נכשלה: ${res.message ?? "שגיאה"}. השינוי לא נשמר.`,
            502,
          );
        }
      } catch (e) {
        if (e instanceof KesherConfigError) {
          throw new ApiError(
            "החלפת כרטיס בהוראת קבע דורשת טוקן API של קשר (KESHER_API_TOKEN) שעדיין לא הוגדר.",
            400,
          );
        }
        throw e;
      }
    }
  }

  // Recompute the ₪ value (amountIls/exchangeRate) whenever the amount or currency
  // changes — otherwise a stale amountIls lingers and inflates every total that uses
  // it (e.g. lowering 3600→300 left amountIls=3600 → committed = 3600×payments).
  let fx: { exchangeRate: number | null; amountIls: number | null } | undefined;
  if (data.recurringAmount !== undefined || data.currency !== undefined || data.startDate !== undefined) {
    const newAmount = Number(data.recurringAmount ?? existing.recurringAmount);
    const newCurrency = data.currency ?? existing.currency;
    fx = await convertToIls(newAmount, newCurrency, data.startDate ?? existing.startDate);
  }

  const obligation = await prisma.obligation.update({
    where: { id },
    data: fx ? { ...data, exchangeRate: fx.exchangeRate, amountIls: fx.amountIls } : data,
    include: { category: true, contact: true },
  });

  // A category change moves the obligation in/out of תרומות מיוחדות: keep its donation row in step.
  if (data.categoryId !== undefined && data.categoryId !== existing.categoryId) {
    await prisma.$transaction((tx) => syncDonationFromObligation(tx, id));
    // The obligation's transactions follow it: any of them that carries its own (older) category
    // would otherwise keep showing — and being reported — under the previous one.
    await prisma.transaction.updateMany({ where: { obligationId: id }, data: { categoryId: data.categoryId ?? null } });
  }

  // Unlinking an obligation from a contact (→ הכנסות, standalone): detach its
  // transactions too, so the record no longer shows under that customer.
  if (data.contactId === null && existing.contactId !== null) {
    await prisma.transaction.updateMany({ where: { obligationId: id }, data: { contactId: null } });
  }

  return serialize(obligation);
});

// DELETE removes the local record (and cancels the hok in Kesher first, if any).
export const DELETE = handler(async (req, ctx) => {
  const id = await getId(ctx);
  const { searchParams } = new URL(req.url);
  // ?kesherCancel=false → remove from the system only, leave the hok live in Kesher.
  const kesherCancel = searchParams.get("kesherCancel") !== "false";
  // ?removeCard=true → also delete the linked card from the contact (if unused elsewhere).
  const removeCard = searchParams.get("removeCard") === "true";
  const refund = searchParams.get("refund") === "true";
  await deleteObligationCascade(id, { kesherCancel, removeCard, refund, cancelCharges: true });
  return { ok: true };
});
