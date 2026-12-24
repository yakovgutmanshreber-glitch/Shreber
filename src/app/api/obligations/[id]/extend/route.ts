import { prisma } from "@/lib/prisma";
import { handler, ApiError } from "@/lib/api";
import { POST as createAndCharge } from "../../create-and-charge/route";

// POST /api/obligations/[id]/extend — continue a finished (or finite) credit
// הוראת קבע without limit. Kesher won't edit a hok it has closed, so we open a NEW
// unlimited hok on the same card/amount/day, starting on the next charge day, and
// link it to the old one in the comment. The old row stays as history.
export const POST = handler(async (req, ctx) => {
  const { id } = await ctx.params;
  const old = await prisma.obligation.findUnique({
    where: { id: Number(id) },
    include: { transactions: { select: { transactionDate: true }, orderBy: { transactionDate: "desc" }, take: 1 } },
  });
  if (!old) throw new ApiError("התחייבות לא נמצאה", 404);
  if (old.paymentMethod !== "credit" || old.chargeType !== "recurring" || !old.kesherObligationReference) {
    throw new ApiError("הארכה זמינה רק להוראת קבע באשראי שמנוהלת בקשר", 400);
  }
  if (!old.creditCardId) throw new ApiError("להוראה אין כרטיס שמור — יש להוסיף כרטיס קודם", 400);
  if (!old.contactId) throw new ApiError("ההוראה לא משויכת לאיש קשר", 400);

  // Next charge day strictly after today and after the last charge.
  const day = old.chargeDay ?? new Date(old.startDate).getDate();
  const base = new Date();
  base.setHours(0, 0, 0, 0);
  const last = old.transactions[0]?.transactionDate;
  if (last && new Date(last) > base) base.setTime(new Date(last).getTime());
  let y = base.getFullYear();
  let m = base.getMonth();
  const pickDate = (yy: number, mm: number) => {
    const dim = new Date(yy, mm + 1, 0).getDate();
    return new Date(Date.UTC(yy, mm, Math.min(day, dim)));
  };
  let start = pickDate(y, m);
  while (start.getTime() <= Date.UTC(base.getFullYear(), base.getMonth(), base.getDate())) {
    m += 1;
    if (m > 11) {
      m = 0;
      y += 1;
    }
    start = pickDate(y, m);
  }

  const payload = {
    kind: old.kind,
    categoryId: old.categoryId,
    contactId: old.contactId,
    chargeType: "recurring",
    recurringAmount: Number(old.recurringAmount),
    currency: old.currency,
    numPayments: 9999,
    chargeDay: day,
    startDate: start.toISOString().slice(0, 10),
    paymentMethod: "credit",
    projectNumber: old.projectNumber,
    comment: `המשך להוראה ${old.kesherObligationReference}`,
    useCardId: old.creditCardId,
  };
  const forwarded = new Request(new URL("/api/obligations/create-and-charge", req.url), {
    method: "POST",
    headers: req.headers,
    body: JSON.stringify(payload),
  });
  const res = await createAndCharge(forwarded, ctx);
  if (!res.ok) {
    const j = (await res.json().catch(() => ({}))) as { error?: string; message?: string };
    throw new ApiError(j.error ?? j.message ?? "יצירת ההוראה החדשה נכשלה", res.status);
  }
  return { ok: true, startDate: payload.startDate };
});
