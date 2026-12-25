import { prisma } from "@/lib/prisma";
import { handler, serialize, ApiError } from "@/lib/api";

const YEAR = 'תשפ"ז';
// Added in this order, numbered from 322 (ויחי is already 321).
const PARSHIOT = [
  "שמות", "וארא", "בא", "בשלח", "יתרו", "משפטים", "תרומה", "תצוה", "כי תשא", "ויקהל", "פקודי",
  "ויקרא", "צו", "שמיני", "תזריע", "מצורע", "שבת חול המועד פסח", "אחרי מות", "קדושים", "אמור",
  "בהר", "בחוקותי", "במדבר", "נשא", "בהעלותך", "שלח", "קרח", "חוקת", "בלק", "פינחס", "מטות-מסעי",
  "דברים", "ואתחנן", "עקב", "ראה", "שופטים", "כי תצא", "כי תבוא", "נצבים-וילך",
];
const label = (p: string) => `${p.startsWith("שבת") ? "" : "פרשת "}${p} ${YEAR}`;

// POST /api/categories/add-parshiot (admin) { preview?: boolean }
// Adds the תשפ"ז parsha categories under גיליון, numbered 322… in order (same-number duplicates
// are allowed — the owner removes the empty old ones by hand), copying main category / scopes /
// price / note from category 321, and stamps 321 with the year. Also removes the earlier
// UNNUMBERED copies ("פרשת X תשפ"ז") — only if nothing references them. preview=true changes nothing.
export const POST = handler(async (req) => {
  const body = await req.json().catch(() => ({}));
  const preview = Boolean((body as { preview?: boolean }).preview);

  const base = await prisma.category.findFirst({ where: { category: { startsWith: "321 " } } });
  if (!base) throw new ApiError('לא נמצאה קטגוריה שמתחילה ב-"321"', 404);

  const existing = await prisma.category.findMany({ select: { category: true } });
  const taken = new Set(existing.map((c) => c.category.trim()));
  const toRename = !base.category.includes(YEAR) ? `${base.category} ${YEAR}` : null;

  const plan = PARSHIOT.map((p, i) => ({ name: `${322 + i} ${label(p)}`, skip: false })).map((x) => ({
    ...x,
    skip: taken.has(x.name),
  }));

  const oldNames = PARSHIOT.map(label);
  const removable = await prisma.category.findMany({
    where: {
      category: { in: oldNames },
      obligations: { none: {} },
      transactions: { none: {} },
      specialDonations: { none: {} },
    },
    select: { id: true, category: true },
  });

  if (preview) {
    return serialize({
      ok: true,
      preview: true,
      rename: toRename ? { from: base.category, to: toRename } : null,
      add: plan.filter((x) => !x.skip).map((x) => x.name),
      skipped: plan.filter((x) => x.skip).map((x) => x.name),
      remove: removable.map((c) => c.category),
    });
  }

  if (toRename) await prisma.category.update({ where: { id: base.id }, data: { category: toRename } });
  const removed = await prisma.category.deleteMany({ where: { id: { in: removable.map((c) => c.id) } } });
  let created = 0;
  for (const x of plan) {
    if (x.skip) continue;
    await prisma.category.create({
      data: {
        mainCategory: base.mainCategory,
        category: x.name,
        defaultPrice: base.defaultPrice,
        note: base.note,
        scopes: base.scopes,
      },
    });
    created++;
  }
  return serialize({ ok: true, renamed: Boolean(toRename), created, removed: removed.count });
});
