import { prisma } from "@/lib/prisma";
import { handler, serialize } from "@/lib/api";
import { contactSchema } from "@/lib/schemas";
import { rememberOption } from "@/lib/list-options";

export const GET = handler(async (req) => {
  const { searchParams } = new URL(req.url);
  const q = searchParams.get("q")?.trim();
  const where = q
    ? {
        OR: [
          { firstName: { contains: q } },
          { lastName: { contains: q } },
          { phone: { contains: q } },
          { email: { contains: q } },
          { city: { contains: q } },
        ],
      }
    : {};
  // Counts via two light GROUP BY queries (the per-row _count include was slow with a big contacts list).
  const [rows, oblCounts, txCounts] = await Promise.all([
    prisma.contact.findMany({ where, orderBy: [{ lastName: "asc" }, { firstName: "asc" }] }),
    prisma.obligation.groupBy({ by: ["contactId"], where: { contactId: { not: null } }, _count: { _all: true } }),
    prisma.transaction.groupBy({ by: ["contactId"], where: { contactId: { not: null } }, _count: { _all: true } }),
  ]);
  const ob = new Map(oblCounts.map((r) => [r.contactId, r._count._all]));
  const tx = new Map(txCounts.map((r) => [r.contactId, r._count._all]));
  const contacts = rows.map((c) => ({ ...c, _count: { obligations: ob.get(c.id) ?? 0, transactions: tx.get(c.id) ?? 0 } }));
  return serialize(contacts);
});

export const POST = handler(async (req) => {
  const body = await req.json();
  const data = contactSchema.parse(body);
  const contact = await prisma.contact.create({ data });
  await rememberOption("city", data.city);
  await rememberOption("country", data.country);
  return serialize(contact);
});
