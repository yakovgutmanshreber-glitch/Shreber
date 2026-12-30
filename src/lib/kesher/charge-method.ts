export type ChargeMethod = "credit" | "bank" | "cash" | "check" | "bit";

/** Kesher's payment method as text (Hebrew or English) → our enum. Returns null when it says nothing usable. */
export function methodFromText(v: unknown): ChargeMethod | null {
  const t = String(v ?? "").trim();
  if (!t) return null;
  const low = t.toLowerCase();
  if (t.includes("מזומן") || low.includes("cash")) return "cash";
  if (t.includes("המחאה") || t.includes("שיק") || t.includes("צ'ק") || low.includes("check") || low.includes("cheque")) return "check";
  if (t.includes("העברה") || t.includes("בנק") || t.includes("הו\"ק") || low.includes("bank")) return "bank";
  if (t.includes("ביט") || low.includes("bit")) return "bit";
  if (t.includes("אשראי") || low.includes("credit") || low.includes("card")) return "credit";
  return null;
}

/** Numeric ChargeOption.Type: 1 credit, 2 bank, 3 cash, 4 check. */
export function methodFromCode(n: unknown): ChargeMethod | null {
  switch (Number(String(n ?? "").trim())) {
    case 1:
      return "credit";
    case 2:
      return "bank";
    case 3:
      return "cash";
    case 4:
      return "check";
    default:
      return null;
  }
}
