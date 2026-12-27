// A special donation can be kept off the contact's card ("לא להעלות לאיש קשר"). To avoid a
// database change the flag lives in the note, as an invisible prefix that is stripped everywhere
// the note is shown or edited.
export const HIDE_MARK = "\u2063\u200B\u2063";
export const isHiddenDonation = (note: string | null | undefined) => (note ?? "").startsWith(HIDE_MARK);
export const stripHideMark = (note: string | null | undefined) =>
  isHiddenDonation(note) ? (note ?? "").slice(HIDE_MARK.length) : (note ?? "");
export const withHideMark = (note: string, hide: boolean) => (hide ? HIDE_MARK + note : note);
