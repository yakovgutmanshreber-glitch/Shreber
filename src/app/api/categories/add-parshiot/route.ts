import { prisma } from "@/lib/prisma";
import { handler, serialize, ApiError } from "@/lib/api";

const YEAR = 'תשפ"ז';
// Numbered 322… in this order; ויחי is already 321.
const PARSHIOT = [
  "שמות", "וארא", "בא", "בשלח", "יתרו", "משפטים", "תרומה", "תצוה", "כי תשא", "ויקהל", "פקודי",
  "ויקרא", "צו", "שמיני", "תזריע", "מצורע", "שבת חול המועד פסח", "אחרי מות", "קדושים", "אמור",
  "בהר", "בחוקותי", "במדבר", "נשא", "בהעלותך", "שלח", "קרח", "חוקת", "בלק", "פינחס", "מטות-מסעי",
  "דברים", "ואתחנן", "עקב", "ראה", "שופטים", "כי תצא", "כי תבוא", "נצבים-וילך",
];

// POST /api/categories/add-parshiot (admin) — adds the תשפ"ז parsha categories under גיליון,
// copying main category / scopes / price / note from category 321, and stamps 321 with the year.
export const POST = handler(async () => {
  const base = await prisma.category.findFirst({ where: { category: { startsWith: "321 " } } });
  if (!base) throw new ApiError('לא נמצאה קטגוריה שמתחילה ב-"321"', 404);

  let renamed = false;
  if (!base.category.includes(YEAR)) {
    await prisma.category.update({ where: { id: base.id }, data: { category: `${base.category} ${YEAR}` } });
    renamed = true;
  }

  const existing = await prisma.category.findMany({
    where: { mainCategory: base.mainCategory },
    select: { category: true },
  });
  const taken = new Set(existing.map((c) => c.category.split(" ")[0]));
  const created: string[] = [];
  const skipped: string[] = [];
  for (let i = 0; i < PARSHIOT.length; i++) {
    const n = 322 + i;
    const p = PARSHIOT[i];
    const name = `${n} ${p.startsWith("שבת") ? "" : "פרשת "}${p} ${YEAR}`;
    if (taken.has(String(n))) {
      skipped.push(name);
      continue;
    }
    await prisma.category.create({
      data: {
        mainCategory: base.mainCategory,
        category: name,
        defaultPrice: base.defaultPrice,
        note: base.note,
        scopes: base.scopes,
      },
    });
    created.push(name);
  }
  return serialize({ ok: true, renamed, base: base.category, created: created.length, skipped, first: created[0], last: created[created.length - 1] });
});
