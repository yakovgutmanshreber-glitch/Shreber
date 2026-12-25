import { prisma } from "@/lib/prisma";
import { handler, serialize, ApiError } from "@/lib/api";

const YEAR = 'תשפ"ז';
// Added in this order, named without numbers; ויחי is category 321.
const PARSHIOT = [
  "שמות", "וארא", "בא", "בשלח", "יתרו", "משפטים", "תרומה", "תצוה", "כי תשא", "ויקהל", "פקודי",
  "ויקרא", "צו", "שמיני", "תזריע", "מצורע", "שבת חול המועד פסח", "אחרי מות", "קדושים", "אמור",
  "בהר", "בחוקותי", "במדבר", "נשא", "בהעלותך", "שלח", "קרח", "חוקת", "בלק", "פינחס", "מטות-מסעי",
  "דברים", "ואתחנן", "עקב", "ראה", "שופטים", "כי תצא", "כי תבוא", "נצבים-וילך",
];

// POST /api/categories/add-parshiot (admin) — adds the תשפ"ז parsha categories (names only, no numbers) under גיליון,
// copying main category / scopes / price / note from category 321, and stamps 321 with the year.
export const POST = handler(async () => {
  const base = await prisma.category.findFirst({ where: { category: { startsWith: "321 " } } });
  if (!base) throw new ApiError('לא נמצאה קטגוריה שמתחילה ב-"321"', 404);

  let renamed = false;
  if (!base.category.includes(YEAR)) {
    await prisma.category.update({ where: { id: base.id }, data: { category: `${base.category} ${YEAR}` } });
    renamed = true;
  }

  // Each parsha belongs to its fixed number (322…). If a category with that number already exists
  // it is the one that gets the year; the number-less duplicate created earlier is removed (only
  // when nothing references it). A parsha with no numbered category is created by name.
  const all = await prisma.category.findMany({ where: { mainCategory: base.mainCategory } });
  const byName = new Map(all.map((c) => [c.category.trim(), c]));
  const created: string[] = [];
  const skipped: string[] = [];
  const renamedList: string[] = [];
  const removed: string[] = [];
  const kept: string[] = [];
  const mismatch: string[] = [];
  for (let i = 0; i < PARSHIOT.length; i++) {
    const n = 322 + i;
    const p = PARSHIOT[i];
    const plain = `${p.startsWith("שבת") ? "" : "פרשת "}${p} ${YEAR}`;
    const dup = byName.get(plain);
    const numbered = all.find((c) => c.category.startsWith(`${n} `) && c.id !== dup?.id);
    if (numbered) {
      if (!numbered.category.includes(p)) mismatch.push(numbered.category);
      if (!numbered.category.includes(YEAR)) {
        await prisma.category.update({ where: { id: numbered.id }, data: { category: `${numbered.category} ${YEAR}` } });
        renamedList.push(`${numbered.category} ${YEAR}`);
      } else skipped.push(numbered.category);
      if (dup) {
        const refs =
          (await prisma.obligation.count({ where: { categoryId: dup.id } })) +
          (await prisma.transaction.count({ where: { categoryId: dup.id } })) +
          (await prisma.specialDonation.count({ where: { categoryId: dup.id } }));
        if (refs === 0) {
          await prisma.category.delete({ where: { id: dup.id } });
          removed.push(plain);
        } else kept.push(plain);
      }
    } else if (!dup) {
      await prisma.category.create({
        data: {
          mainCategory: base.mainCategory,
          category: plain,
          defaultPrice: base.defaultPrice,
          note: base.note,
          scopes: base.scopes,
        },
      });
      created.push(plain);
    }
  }
  return serialize({ ok: true, renamed, base: base.category, created: created.length, renamedCount: renamedList.length, removed: removed.length, kept, mismatch, skipped: skipped.length });
});
