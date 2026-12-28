import { prisma } from "@/lib/prisma";
import { handler, ApiError } from "@/lib/api";

// Attachments (pasted screenshots, files) of a special donation. No schema change is possible, so each file is
// a row in WebhookLog: entityType "sd-file", status = donation id, headers = {name,type,size}, payload = base64.
const TYPE = "sd-file";
const MAX_BYTES = 3 * 1024 * 1024;

type Meta = { name: string; type: string; size: number };
const meta = (h: string | null): Meta => {
  try {
    return JSON.parse(h ?? "{}") as Meta;
  } catch {
    return { name: "קובץ", type: "application/octet-stream", size: 0 };
  }
};

// GET ?donationId=N → list; GET ?id=F → one file {name,type,data}
export const GET = handler(async (req) => {
  const url = new URL(req.url);
  const id = Number(url.searchParams.get("id"));
  if (id) {
    const r = await prisma.webhookLog.findFirst({ where: { id, entityType: TYPE } });
    if (!r) throw new ApiError("הקובץ לא נמצא", 404);
    const m = meta(r.headers);
    return { id: r.id, name: m.name, type: m.type, data: r.payload };
  }
  if (url.searchParams.get("all") === "1") {
    const rows = await prisma.webhookLog.findMany({
      where: { entityType: TYPE },
      select: { id: true, status: true, headers: true },
      orderBy: { id: "asc" },
    });
    const byDonation: Record<string, { id: number; name: string; type: string }[]> = {};
    for (const r of rows) (byDonation[r.status] ??= []).push({ id: r.id, name: meta(r.headers).name, type: meta(r.headers).type });
    return byDonation;
  }
  const donationId = Number(url.searchParams.get("donationId"));
  if (!donationId) throw new ApiError("חסר מזהה תרומה", 400);
  const rows = await prisma.webhookLog.findMany({
    where: { entityType: TYPE, status: String(donationId) },
    select: { id: true, headers: true, createdAt: true },
    orderBy: { id: "asc" },
  });
  return rows.map((r) => ({ id: r.id, ...meta(r.headers), createdAt: r.createdAt }));
});

export const POST = handler(async (req) => {
  const b = (await req.json()) as { donationId?: number; name?: string; type?: string; data?: string };
  if (!b.donationId || !b.data) throw new ApiError("חסרים נתונים", 400);
  const approx = Math.floor((b.data.length * 3) / 4);
  if (approx > MAX_BYTES) throw new ApiError("הקובץ גדול מדי (עד 3MB)", 413);
  const exists = await prisma.specialDonation.findUnique({ where: { id: b.donationId }, select: { id: true } });
  if (!exists) throw new ApiError("תרומה לא נמצאה", 404);
  const row = await prisma.webhookLog.create({
    data: {
      entityType: TYPE,
      status: String(b.donationId),
      headers: JSON.stringify({ name: (b.name || "קובץ").slice(0, 120), type: b.type || "application/octet-stream", size: approx }),
      payload: b.data,
    },
  });
  return { id: row.id };
});

export const DELETE = handler(async (req) => {
  const id = Number(new URL(req.url).searchParams.get("id"));
  if (!id) throw new ApiError("חסר מזהה", 400);
  await prisma.webhookLog.deleteMany({ where: { id, entityType: TYPE } });
  return { ok: true };
});
