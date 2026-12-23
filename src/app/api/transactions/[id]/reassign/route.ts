import { prisma } from "@/lib/prisma";
import { handler, ApiError } from "@/lib/api";
import { openDebts, paymentGroup, reassignPayment } from "@/lib/payment-allocation";

async function getId(ctx: { params: Promise<Record<string, string>> }) {
  const n = Number((await ctx.params).id);
  if (!Number.isInteger(n)) throw new ApiError("מזהה לא תקין", 400);
  return n;
}

// GET → the payment's total and the debts it could cover (balances as if this
// payment had not been applied yet).
export const GET = handler(async (_req, ctx) => {
  const g = await paymentGroup(await getId(ctx));
  if (!g || !g.kesherTx) throw new ApiError("זו לא עסקה שהגיעה מקשר", 400);
  const contactId = g.kesherTx.contactId ?? g.rows.find((r) => r.contactId)?.contactId;
  if (!contactId) throw new ApiError("העסקה לא משויכת לאיש קשר", 400);
  const own = new Map<number, number>();
  for (const r of g.rows) if (r.obligationId) own.set(r.obligationId, (own.get(r.obligationId) ?? 0) + Number(r.amountIls ?? r.amount));
  const debts = await openDebts(contactId);
  const out = debts.map((d) => ({ id: d.id, label: d.label, balance: Math.round((d.balance + (own.get(d.id) ?? 0)) * 100) / 100 }));
  // Debts this payment already closed are no longer "open" — list them too.
  for (const [oid, amt] of own) {
    if (out.some((d) => d.id === oid)) continue;
    const o = await prisma.obligation.findUnique({ where: { id: oid }, include: { category: { select: { category: true } } } });
    if (o && o.chargeType === "onetime" && !o.kesherObligationReference) {
      out.push({ id: oid, label: o.category?.category ?? o.comment ?? `התחייבות ${oid}`, balance: Math.round(amt * 100) / 100 });
    }
  }
  return { total: g.total, debts: out };
});

// POST { targetObligationId } → cover that debt first, then the rest oldest-first.
export const POST = handler(async (req, ctx) => {
  const { targetObligationId } = (await req.json()) as { targetObligationId?: number };
  if (!targetObligationId) throw new ApiError("לא נבחר חוב", 400);
  const err = await reassignPayment(await getId(ctx), Number(targetObligationId));
  if (err) throw new ApiError(err, 400);
  return { ok: true };
});
