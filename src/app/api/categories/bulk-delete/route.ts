import { prisma } from "@/lib/prisma";
import { handler, serialize, ApiError } from "@/lib/api";
import { z } from "zod";

const schema = z.object({ ids: z.array(z.number().int()).min(1).max(500), preview: z.boolean().optional() });

// POST /api/categories/bulk-delete (admin) { ids, preview? }
// preview → how many of them are still referenced (their records stay but lose the category).
export const POST = handler(async (req) => {
  const { ids, preview } = schema.parse(await req.json());
  const cats = await prisma.category.findMany({
    where: { id: { in: ids } },
    select: {
      id: true,
      category: true,
      _count: { select: { obligations: true, transactions: true, specialDonations: true } },
    },
  });
  if (cats.length === 0) throw new ApiError("לא נמצאו קטגוריות", 404);
  const inUse = cats
    .map((c) => ({ name: c.category, refs: c._count.obligations + c._count.transactions + c._count.specialDonations }))
    .filter((c) => c.refs > 0);
  if (preview) return serialize({ ok: true, count: cats.length, inUse });
  const r = await prisma.category.deleteMany({ where: { id: { in: cats.map((c) => c.id) } } });
  return serialize({ ok: true, deleted: r.count });
});
