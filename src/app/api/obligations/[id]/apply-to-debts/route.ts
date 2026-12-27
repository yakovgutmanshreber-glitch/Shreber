import { handler, ApiError } from "@/lib/api";
import { openDebts, applyShellToDebts } from "@/lib/payment-allocation";

async function getId(ctx: { params: Promise<Record<string, string>> }) {
  const n = Number((await ctx.params).id);
  if (!Number.isInteger(n)) throw new ApiError("מזהה לא תקין", 400);
  return n;
}

// GET ?contactId= → the contact's open debts (what a payment could be taken off).
export const GET = handler(async (req, ctx) => {
  const id = await getId(ctx);
  const contactId = Number(new URL(req.url).searchParams.get("contactId"));
  if (!Number.isInteger(contactId)) throw new ApiError("חסר איש קשר", 400);
  const debts = await openDebts(contactId, id);
  return debts.map((d) => ({ id: d.id, label: d.label, balance: d.balance }));
});

// POST { contactId, targetObligationId? } → apply this record's payments to the contact's debts.
export const POST = handler(async (req, ctx) => {
  const id = await getId(ctx);
  const { contactId, targetObligationId } = (await req.json()) as { contactId?: number; targetObligationId?: number };
  if (!contactId) throw new ApiError("חסר איש קשר", 400);
  try {
    const applied = await applyShellToDebts(id, Number(contactId), targetObligationId ? Number(targetObligationId) : undefined);
    return { applied };
  } catch (e) {
    throw new ApiError(e instanceof Error ? e.message : "שגיאה", 400);
  }
});
