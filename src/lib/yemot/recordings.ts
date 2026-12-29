// The owner's own recorded voice for the fixed sentences of ext 5 (files /5/rec/<key>.wav on the line, recorded in
// the hidden ext 5/9). A sentence plays from its recording when the file exists; otherwise it stays text-to-speech.
// The list of existing files comes from the line's worker (GET /ext5-rec-list, header X-Tx-Key), cached a minute.

const LIST_URL = process.env.YEMOT_REC_LIST_URL || "https://kav-hatzbaa.ths4154423.workers.dev/ext5-rec-list";

// key → the exact fixed sentence (as the site speaks it today)
export const FIXED: Record<string, string> = {
  d_phone: "הקש את מספר הטלפון של התורם, ובסיום סולמית",
  d_nf: "התורם לא נמצא. להוספת איש קשר חדש הקש 1, להקשת מספר אחר הקש 2, לתפריט הראשי הקש 0",
  name: "הקלד את השם בספרות. כל אות לפי מקומה באלף בית, א אחד, ב שתיים, ועד ת עשרים ושתיים. אחרי כל אות הקש כוכבית. בין שם פרטי למשפחה הקש אפס וכוכבית. בסיום הקש סולמית",
  name_bad: "לא הובן",
  m_saved: "למזומן הקש 1, לשיק הקש 2, להעברה בנקאית הקש 3, לכרטיס אשראי שמור הקש 4, לכרטיס אשראי חדש הקש 5",
  m_card: "למזומן הקש 1, לשיק הקש 2, להעברה בנקאית הקש 3, לכרטיס אשראי הקש 4, לכרטיס אשראי חדש הקש 5",
  nocard: "לתורם אין כרטיס אשראי שמור. להוספת כרטיס הקש 1, לחזרה לתפריט הקודם הקש 2, לתפריט הראשי הקש 0",
  ctype: "לחיוב רגיל הקש 1, לתשלומים הקש 2, להוראת קבע חודשית הקש 3",
  npay: "הקש את מספר התשלומים, ובסיום סולמית",
  months: "הקש את מספר החודשים להוראת הקבע. להוראה ללא הגבלה הקש אפס, ובסיום סולמית",
  declined: "החיוב נדחה. לא נרשם דבר",
  hokfail: "הוראת הקבע נוצרה אך החיוב הראשון נדחה. בדוק באתר",
  handover: "מעביר לסליקה מאובטחת. יש להקיש שוב את מספר הטלפון של התורם ואת הסכום",
  currency: "לשקלים הקש 1, לדולר הקש 2, לאירו הקש 3, ללירות שטרלינג הקש 4, לדולר קנדי הקש 5, לפרנק שוויצרי הקש 6",
  m_basic: "למזומן הקש 1, לשיק הקש 2, להעברה בנקאית הקש 3",
  cancelled: "הפעולה בוטלה",
  dup: "הפעולה כבר נרשמה",
  err: "אירעה שגיאה. נסה שוב",
  err_none: "אירעה שגיאה. לא נרשם דבר. נסה שוב",
  cat_q: "לקביעת קטגוריה הקש 1, להמשך בלי קטגוריה הקש 2",
  cat_say: "אמור אחרי הצליל את הקטגוריה",
  cat_none: "לא נמצאה קטגוריה מתאימה. להקלטה מחדש הקש 1, להמשך בלי קטגוריה הקש 2",
  cat_tail: "להקלטה מחדש הקש 0, להמשך בלי קטגוריה הקש 9",
  handover2: "מעביר לסליקה מאובטחת",
  i_phone: "הקש את מספר הטלפון של המשלם, ובסיום סולמית. להכנסה בכרטיס אשראי בלי שם הקש אפס וסולמית",
  info_phone: "הקש את מספר הטלפון, ובסיום סולמית",
  info_nf: "התורם לא נמצא. הקש שוב את מספר הטלפון, ובסיום סולמית",
  e_amt: "הקש את סכום ההוצאה, ובסיום סולמית",
  unauth: "השלוחה אינה מורשית",
  unauth2: "המספר שלך אינו מורשה לבצע פעולה זו",
  confirm: "לאישור הקש 1, לביטול הקש 2",
  thanks: "תודה",
  debt_thanks: "הסכום ירד מהחוב. תודה",
};

export const clean = (t: string) =>
  t.replace(/[\u0022\u0027\u05F3\u05F4]/g, "").replace(/[^\u05D0-\u05EA0-9 ]/g, " ").replace(/\s+/g, " ").trim();

// longest sentence first, so a long recording wins over the short one inside it
const NORMALIZED = Object.entries(FIXED)
  .map(([key, text]) => ({ key, norm: clean(text) }))
  .sort((a, b) => b.norm.length - a.norm.length);

let have = new Set<string>();
let fetchedAt = 0;

/** Refresh the list of recorded keys (at most once a minute; a failure keeps the old list). */
export async function refreshRecordings(): Promise<void> {
  if (Date.now() - fetchedAt < 60_000) return;
  fetchedAt = Date.now();
  const key = process.env.YEMOT_TX_KEY;
  if (!key) return;
  try {
    const res = await fetch(LIST_URL, { headers: { "X-Tx-Key": key }, signal: AbortSignal.timeout(1500) });
    if (!res.ok) return;
    const j = (await res.json()) as { files?: string[] };
    have = new Set((j.files ?? []).map((f) => f.replace(/\.wav$/i, "")));
  } catch {
    /* keep the previous list */
  }
}

/** Yemot prompt for a text: recorded pieces as f-/5/rec/<key>, the rest as t- text, joined by "." */
export function compose(text: string): string {
  const c = clean(text);
  const segs = split(c);
  return segs.join(".");
}

function split(c: string): string[] {
  if (!c) return [];
  if (have.size > 0) {
    for (const { key, norm } of NORMALIZED) {
      if (!have.has(key)) continue;
      let at = c.indexOf(norm);
      while (at >= 0) {
        const before = at === 0 || c[at - 1] === " ";
        const after = at + norm.length === c.length || c[at + norm.length] === " ";
        if (before && after) {
          return [...split(c.slice(0, at).trim()), `f-/5/rec/${key}`, ...split(c.slice(at + norm.length).trim())];
        }
        at = c.indexOf(norm, at + 1);
      }
    }
  }
  return [`t-${c}`];
}
