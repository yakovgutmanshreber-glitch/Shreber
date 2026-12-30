import { SPLIT_PREFIX } from "@/lib/payment-allocation-const";

type T = { comment?: string | null; kesherObligationReference?: string | null; kesherNumTransaction?: string | null };

/** The note cell of a transaction: split payments get ✂ and the Kesher reference (אסמכתא) on every part. */
export function TxNote({ t }: { t: T }) {
  const c = t.comment ?? "";
  if (!c.startsWith(SPLIT_PREFIX)) return <>{c || "—"}</>;
  // "חלק מעסקת קשר <num> (סה"כ N)" — <num> is the Kesher transaction number of the whole payment.
  const num = c.slice(SPLIT_PREFIX.length).trim().split(" ")[0];
  const ref = t.kesherObligationReference || (num && !num.startsWith("#") ? num : null);
  return (
    <span title="עסקה מפוצלת בין קטגוריות">
      <span className="ml-1">✂</span>
      {ref ? <b className="num ml-1">אסמכתא {ref}</b> : null}
      <span className="text-xs text-gray-400">{c.slice(SPLIT_PREFIX.length).replace(/^\s*\S+\s*/, "")}</span>
    </span>
  );
}
