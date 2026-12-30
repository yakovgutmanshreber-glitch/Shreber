// A special donation can be kept off the contact's card ("לא להעלות לאיש קשר"). To avoid a
// database change the flag lives in the note, as an invisible prefix that is stripped everywhere
// the note is shown or edited.
export const HIDE_MARK = "\u2063\u200B\u2063";
export const isHiddenDonation = (note: string | null | undefined) => (note ?? "").startsWith(HIDE_MARK);
export const stripHideMark = (note: string | null | undefined) =>
  isHiddenDonation(note) ? (note ?? "").slice(HIDE_MARK.length) : (note ?? "");
export const withHideMark = (note: string, hide: boolean) => (hide ? HIDE_MARK + note : note);

// "שולם" per donation row — amount paid + how (credit/cash/check/bank). Same no-schema trick: an
// invisible block (Unicode tag characters) right after the hide mark, stripped wherever the note is shown.
export const PAID_START = "\u2063\u200C\u2063";
export const PAID_METHODS: Record<string, string> = { credit: "אשראי", cash: "מזומן", check: "צ'ק", bank: "העברה", bit: "ביט" };
const enc = (t: string) => [...t].map((c) => String.fromCodePoint(0xe0000 + c.charCodeAt(0))).join("");
const dec = (t: string) => [...t].map((c) => String.fromCharCode((c.codePointAt(0) ?? 0xe0000) - 0xe0000)).join("");
const PAID_RE = /\u2063\u200C\u2063([\u{e0020}-\u{e007e}]+)\u2063/u;

/** The note as typed, without any invisible marks (hidden flag and paid block). */
export const cleanNote = (note: string | null | undefined) =>
  stripHideMark(note).replace(PAID_RE, "");
export function parsePaid(note: string | null | undefined): { paid: number; method: string } | null {
  const m = stripHideMark(note).match(PAID_RE);
  if (!m) return null;
  const [p, method] = dec(m[1]).split("|");
  const paid = Number(p);
  return Number.isFinite(paid) ? { paid, method: method ?? "" } : null;
}
/** Compose the stored note: [hide mark][paid block]text. */
export function composeNote(text: string, hide: boolean, paid: number, method: string): string {
  const block = paid > 0 || method ? PAID_START.slice(0, 0) + "\u2063\u200C\u2063" + enc(`${paid}|${method}`) + "\u2063" : "";
  return withHideMark(block + text, hide);
}
