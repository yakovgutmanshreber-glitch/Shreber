import { prisma } from "@/lib/prisma";
import { handler } from "@/lib/api";

// GET /api/diag/db (admin) — how far is the database from the server? Times a few
// trivial queries and reports the DB host (host only, never credentials).
export const GET = handler(
  async () => {
    const times: number[] = [];
    for (let i = 0; i < 6; i++) {
      const t = Date.now();
      await prisma.$queryRaw`SELECT 1`;
      times.push(Date.now() - t);
    }
    const host = (process.env.DATABASE_URL ?? "").match(/@([^:/?]+)/)?.[1] ?? null;
    const directHost = (process.env.DIRECT_URL ?? "").match(/@([^:/?]+)/)?.[1] ?? null;
    return {
      vercelRegion: process.env.VERCEL_REGION ?? null,
      dbHost: host,
      directHost,
      firstQueryMs: times[0], // includes connecting
      warmQueryMs: times.slice(1), // each is one round trip
    };
  },
  { admin: true },
);
