import { prisma } from "@/lib/prisma";
import { handler, serialize } from "@/lib/api";
import { isDonationCategory, syncDonationFromObligation } from "@/lib/donation-obligation";

// POST /api/special-donations/backfill (admin) { preview? }
// One-time completion: every income obligation of a contact whose category is a
// special-donations one but that has no donation row gets its row.
export const POST = handler(async (req) => {
  const body = await req.json().catch(() => ({}));
  const preview = Boolean((body as { preview?: boolean }).preview);
  const candidates = await prisma.obligation.findMany({
    where: { kind: "income", contactId: { not: null }, categoryId: { not: null } },
    select: { id: true, category: true },
  });
  const linked = new Set(
    (await prisma.specialDonation.findMany({ where: { obligationId: { not: null } }, select: { obligationId: true } })).map(
      (d) => d.obligationId as number,
    ),
  );
  const missing = candidates.filter((o) => isDonationCategory(o.category) && !linked.has(o.id));
  if (preview) return serialize({ ok: true, preview: true, missing: missing.length });
  let created = 0;
  for (const o of missing) {
    const r = await prisma.$transaction((tx) => syncDonationFromObligation(tx, o.id));
    if (r === "created") created++;
  }
  return serialize({ ok: true, created });
});
