import { prisma } from "@/lib/prisma";
import { handler } from "@/lib/api";

// GET /api/webhooks/log (admin) — the latest raw messages Kesher sent to the site, so it is visible
// which fields arrive (phone, AddData, token…). Card tokens are masked down to their last 4 characters.
const mask = (text: string) =>
  text.replace(/("(?:Token|token|CardToken)"\s*:\s*")([^"]+)(")/g, (_m, a: string, v: string, c: string) => `${a}…${v.slice(-4)}${c}`);

export const GET = handler(
  async () => {
    const rows = await prisma.webhookLog.findMany({ orderBy: { id: "desc" }, take: 25 });
    return rows.map((r) => ({
      id: r.id,
      entityType: r.entityType,
      status: r.status,
      error: r.error,
      createdAt: r.createdAt,
      payload: mask(r.payload).slice(0, 6000),
    }));
  },
  { admin: true },
);
