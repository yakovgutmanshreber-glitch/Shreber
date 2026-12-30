import { handler, ApiError } from "@/lib/api";
import { listKesherTransactionsFor, attachKesherTransactions, attachKesherByReference } from "@/lib/kesher/sync";
import { z } from "zod";

// GET  ?from=YYYY-MM-DD&to=YYYY-MM-DD → Kesher transactions that could belong to this obligation (read-only)
// POST { from, to, numTransactions: [...] } → attach the chosen ones to this obligation
export const GET = handler(async (req, ctx) => {
  const { id } = await ctx.params;
  const sp = new URL(req.url).searchParams;
  const from = sp.get("from") ?? "";
  const to = sp.get("to") ?? "";
  if (from.length < 8 || to.length < 8) throw new ApiError("יש לבחור טווח תאריכים", 400);
  return await listKesherTransactionsFor(Number(id), from, to);
});

const schema = z.object({
  from: z.string().min(8),
  to: z.string().min(8),
  numTransactions: z.array(z.string()).min(1),
});
const refSchema = z.object({ reference: z.string().min(1) });

export const POST = handler(async (req, ctx) => {
  const { id } = await ctx.params;
  const raw = await req.json();
  if (raw && typeof raw === "object" && "reference" in raw) {
    const rr = await attachKesherByReference(Number(id), refSchema.parse(raw).reference);
    if (!rr.ok) throw new ApiError(rr.message ?? "שגיאה", 400);
    return rr;
  }
  const b = schema.parse(raw);
  const r = await attachKesherTransactions(Number(id), b.from, b.to, b.numTransactions);
  if (!r.ok) throw new ApiError(r.message ?? "שגיאה", 400);
  return r;
}, { admin: true });
