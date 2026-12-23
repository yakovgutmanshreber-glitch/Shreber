import { prisma } from "@/lib/prisma";
import { handler, serialize, ApiError } from "@/lib/api";

const MARK = "זיכוי";

// POST { credit: boolean } — mark (or unmark) an obligation as a זיכוי. Local label
// only: no money moves in Kesher. The mark is a "זיכוי" prefix on the comment.
export const POST = handler(async (req, ctx) => {
  const { id: raw } = await ctx.params;
  const id = Number(raw);
  if (!Number.isInteger(id)) throw new ApiError("מזהה לא תקין", 400);
  const { credit } = (await req.json()) as { credit?: boolean };
  const o = await prisma.obligation.findUnique({ where: { id }, select: { comment: true } });
  if (!o) throw new ApiError("התחייבות לא נמצאה", 404);
  const old = (o.comment ?? "").trim();
  const marked = old.startsWith(MARK);
  let comment = old;
  if (credit && !marked) comment = old ? `${MARK} | ${old}` : MARK;
  if (!credit && marked) comment = old.replace(/^זיכוי( מקשר( \(Webhook\))?)?\s*\|?\s*/, "");
  const updated = await prisma.obligation.update({ where: { id }, data: { comment: comment || null } });
  return serialize(updated);
});
