import { prisma } from "@/lib/prisma";
import { handler, ApiError } from "@/lib/api";
import { kesher } from "@/lib/kesher/client";
import { methodFromCode, methodFromText, type ChargeMethod } from "@/lib/kesher/charge-method";

// GET /api/obligations/[id]/kesher-check — read-only: ask Kesher about this hok's
// reference (GetObligations) and report whether it knows it. The only thing it may change is the
// payment method (אמצעי תשלום), and only when Kesher states it clearly and it differs from ours.
export const GET = handler(async (_req, ctx) => {
  const { id } = await ctx.params;
  const o = await prisma.obligation.findUnique({ where: { id: Number(id) } });
  if (!o) throw new ApiError("התחייבות לא נמצאה", 404);
  const ref = o.kesherObligationReference;
  if (!ref) throw new ApiError("להתחייבות אין אסמכתא מקשר", 400);

  // Same date formats the existing sync uses for GetObligations.
  const res = await kesher.getObligations("01.01.2015", `${new Date().getFullYear() + 3}.12.31`, ref);

  // Find the record for this reference anywhere in the reply.
  const find = (v: unknown): Record<string, unknown> | null => {
    if (Array.isArray(v)) {
      for (const x of v) {
        const f = find(x);
        if (f) return f;
      }
    } else if (v && typeof v === "object") {
      const o = v as Record<string, unknown>;
      if (String(o.Reference ?? "") === ref) return o;
      for (const x of Object.values(o)) {
        const f = find(x);
        if (f) return f;
      }
    }
    return null;
  };
  let parsed: unknown = res.raw;
  if (typeof parsed === "string") {
    try {
      parsed = JSON.parse(parsed);
    } catch {}
  }
  const rec = find(parsed);
  const pick = (k: string) => (rec && rec[k] != null && rec[k] !== "" ? String(rec[k]) : null);
  const summary = rec
    ? {
        status: pick("Status"),
        statusId: pick("StatusId"),
        sum: pick("Sum"),
        day: pick("Day"),
        startDate: pick("StartDate"),
        endDate: pick("EndDate"),
        payments: pick("NumPayments") ?? pick("FuturePayments"),
        passed: pick("PassedPayments"),
        comment: pick("Comment"),
      }
    : null;

  // Payment method as Kesher states it for the obligation (numeric ChargeOption.Type, or a text field).
  const detectMethod = (r: Record<string, unknown> | null): ChargeMethod | null => {
    if (!r) return null;
    const co = r.ChargeOption && typeof r.ChargeOption === "object" ? (r.ChargeOption as Record<string, unknown>) : null;
    const candidates: unknown[] = [co?.Type, co?.Name, co?.Description, r.ChargeOption, r.ChargeOptionType, r.PaymentMethod, r.PaymentMethodName, r.ChargeType];
    for (const c of candidates) {
      if (c == null || typeof c === "object") continue;
      const m = /^\d+$/.test(String(c).trim()) ? methodFromCode(c) : methodFromText(c);
      if (m) return m;
    }
    return null;
  };
  const detected = detectMethod(rec);
  let methodFixed: { from: string; to: string } | null = null;
  if (detected && detected !== o.paymentMethod) {
    await prisma.obligation.update({ where: { id: o.id }, data: { paymentMethod: detected } });
    methodFixed = { from: o.paymentMethod, to: detected };
  }

  const rawText = JSON.stringify(res.raw ?? {});
  const safe = rawText.replace(/"(password|userName|apiKey)"\s*:\s*"[^"]*"/gi, "");
  return {
    reference: ref,
    summary,
    detectedMethod: detected,
    methodFixed,
    ok: res.ok,
    code: res.code ?? null,
    message: res.message ?? null,
    // True when Kesher's reply mentions this exact reference.
    mentionsReference: rawText.includes(ref),
    raw: safe.slice(0, 3000),
  };
});
