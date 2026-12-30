import { prisma } from "@/lib/prisma";
import { kesher, looksLikeCardNumber } from "@/lib/kesher/client";
import { normalizePhone } from "@/lib/yemot/sync";
import { convertToIls } from "@/lib/currency";
import { sendMail } from "@/lib/mail";
import { applyShellToDebts } from "@/lib/payment-allocation";
import { transcribe, matchCategories } from "@/lib/yemot/category-voice";
import { compose, refreshRecordings } from "@/lib/yemot/recordings";
import type { Prisma } from "@prisma/client";

// Phone-entered transactions: a Yemot HaMashiach "api" extension calls this URL
// after every keypress; we answer with the next Yemot command. Stateless: every
// call carries all values collected so far (donor, amount, currency, method, confirm).
//
// Protection: the extension must send the shared secret (api_add_0=key=…) and the
// caller's number must be in YEMOT_TX_PHONES. Card numbers are NEVER typed on the
// phone — option 4 charges the donor's already-saved card token.
export const dynamic = "force-dynamic";
export const maxDuration = 60;

const METHODS: Record<string, { label: string; kind: "cash" | "check" | "bank" | "credit" }> = {
  "1": { label: "מזומן", kind: "cash" },
  "2": { label: "שיק", kind: "check" },
  "3": { label: "העברה בנקאית", kind: "bank" },
  "4": { label: "כרטיס אשראי שמור", kind: "credit" },
};

// Yemot's text-to-speech / command parser is fragile: keep only Hebrew letters, digits and spaces — a dot would split the text into separate audio segments and hang up the call (quotes are dropped without a gap: בר"י → ברי).
// Currencies offered by key (ISO numeric codes, as used across the site).
const CURRENCIES: Record<string, { code: number; name: string }> = {
  "1": { code: 1, name: "שקלים" },
  "2": { code: 2, name: "דולר" },
  "3": { code: 978, name: "אירו" },
  "4": { code: 826, name: "לירות שטרלינג" },
  "5": { code: 124, name: "דולר קנדי" },
  "6": { code: 756, name: "פרנק שוויצרי" },
};

const say = (t: string) => compose(t);
const reply = (body: string) =>
  new Response(body, { headers: { "Content-Type": "text/plain; charset=utf-8" } });
const finish = (msg: string) => reply(`id_list_message=${say(msg)}&go_to_folder=/`);
// "Digits" reads a typed value digit by digit (phone numbers); "Number" reads it as one number (amounts).
const HEB = "אבגדהוזחטיכלמנסעפצקרשת";
const FINAL: Record<string, string> = { כ: "ך", מ: "ם", נ: "ן", פ: "ף", צ: "ץ" };
const NAME_PROMPT =
  "הקלד את השם בספרות. כל אות לפי מקומה באלף בית, א אחד, ב שתיים, ועד ת עשרים ושתיים. אחרי כל אות הקש כוכבית. בין שם פרטי למשפחה הקש אפס וכוכבית. בסיום הקש סולמית";

/** "13*21*5*0*11*5*14*" → { first: "משה", last: "כהן" } (final letters applied at the end of each word). */
function decodeName(raw: string): { first: string; last: string } {
  const words: string[] = [""];
  for (const tok of raw.split(/[^0-9]+/).filter(Boolean)) {
    const n = Number(tok);
    if (n === 0) {
      if (words[words.length - 1]) words.push("");
    } else if (n >= 1 && n <= 22) {
      words[words.length - 1] += HEB[n - 1];
    }
  }
  const done = words
    .filter(Boolean)
    .map((w) => w.slice(0, -1) + (FINAL[w.slice(-1)] ?? w.slice(-1)));
  return { first: done[0] ?? "", last: done.slice(1).join(" ") };
}

const ask = (prompt: string, name: string, max: number, min = 1, type: "Number" | "Digits" | "No" | "HebrewKeyboard" = "Number") =>
  reply(`read=${say(prompt)}=${name},no,${max},${min},10,${type},no,no,no`);

function allowedCaller(phone: string | null): boolean {
  const list = (process.env.YEMOT_TX_PHONES ?? "")
    .split(",")
    .map((p) => normalizePhone(p.trim()))
    .filter(Boolean);
  const n = normalizePhone(phone);
  return !!n && list.includes(n);
}

// A new card is never typed into our system. The call is handed to the secure clearing extension
// 5/5 (Yemot's built-in credit-card extension, which talks to Kesher directly); the payment reaches
// the site through Kesher's webhook. Yemot does not carry the typed values over, so the donor
// types the phone and the amount again there.
// (The older e-mailed secure-link flow is kept below as sendCardLinkByMail, disabled.)
// Frozen by the owner's decision (receipts would carry the caller's phone, not the donor's): adding a NEW card
// over the phone is switched off. To bring it back, set this to true — nothing else changes.
const NEW_CARD_BY_PHONE = false;

async function sendCardLink(contact: { id: number }, q: URLSearchParams, amount: number, currency: number, categoryId?: number) {
  void sendCardLinkByMail;
  // Remember who the card is for: Kesher's message carries only the caller's phone, so the webhook uses
  // this pending record (same phone, within 15 minutes) to attach the payment and the card to the donor.
  try {
    await prisma.webhookLog.create({
      data: {
        entityType: "pending-card",
        status: "pending",
        payload: JSON.stringify({ callerPhone: q.get("ApiPhone") ?? "", contactId: contact.id, amount, currency, categoryId: categoryId ?? null }),
      },
    });
  } catch {
    /* never block the hand-over */
  }
  return reply(`id_list_message=${say("מעביר לסליקה מאובטחת")}&go_to_folder=/5/90`);
}

async function sendCardLinkByMail(contact: { id: number; firstName: string | null; lastName: string | null; email: string | null; phone: string | null; tz: string | null }) {
  const settings = await prisma.kesherSettings.findFirst();
  if (!settings?.paymentPageId || !settings.paymentPageUrl) return finish("לא הוגדר דף תשלום באתר");
  const res = await kesher.getLinkToken({
    paymentPageId: settings.paymentPageId,
    currency: 1,
    firstName: contact.firstName ?? undefined,
    lastName: contact.lastName ?? undefined,
    mail: contact.email ?? undefined,
    tz: contact.tz ?? undefined,
  } as Parameters<typeof kesher.getLinkToken>[0]);
  const d = (res.data ?? res.raw ?? {}) as Record<string, unknown>;
  const token = d.Token != null ? String(d.Token) : undefined;
  if (!res.ok || !token) return finish("יצירת הקישור נכשלה");
  const base = process.env.AUTH_URL ?? process.env.NEXTAUTH_URL ?? "https://shreber.vercel.app";
  const url = new URL(settings.paymentPageUrl);
  url.searchParams.set("id", String(settings.paymentPageId));
  url.searchParams.set("token", token);
  url.searchParams.set("currency", "1");
  if (contact.firstName) url.searchParams.set("firstname", contact.firstName);
  if (contact.lastName) url.searchParams.set("lastname", contact.lastName);
  if (contact.phone) url.searchParams.set("tel", contact.phone);
  if (contact.email) url.searchParams.set("mail", contact.email);
  if (contact.tz) url.searchParams.set("tz", contact.tz);
  url.searchParams.set("lang", "Hebrew");
  url.searchParams.set("successurl", `${base}/payment/complete`);
  url.searchParams.set("failedurl", `${base}/payment/failed`);
  url.searchParams.set("addactiondata", `contact:${contact.id}`);
  const name = [contact.firstName, contact.lastName].filter(Boolean).join(" ") || "התורם";
  const toDonor = !!contact.email;
  try {
    await sendMail({
      to: toDonor ? contact.email! : undefined, // empty → the operator
      subject: toDonor ? "קישור מאובטח להוספת כרטיס אשראי" : `קישור להוספת כרטיס אשראי עבור ${name}`,
      html: `<div dir="rtl" style="font-family:Arial,sans-serif;font-size:15px"><p>${
        toDonor ? "שלום," : `קישור להוספת כרטיס אשראי עבור ${name} (${contact.phone ?? ""}). יש להעביר אליו:`
      }</p><p><a href="${url.toString()}">לחץ כאן למעבר לדף התשלום המאובטח של קשר</a></p></div>`,
      text: url.toString(),
      contactId: contact.id,
      kind: "email",
    });
  } catch {
    return finish("שליחת הקישור נכשלה");
  }
  return finish(toDonor ? "נשלח לתורם קישור במייל להוספת כרטיס" : "לתורם אין מייל. הקישור נשלח אליך במייל");
}

// Extension 5/3: an income typed on the phone. NOT linked to any contact — it shows up under
// הכנסות, with the payer's name (when the phone is a known contact) and phone in the comment.
/** Optional category chosen by voice (record → transcribe → fuzzy match → press to choose).
 *  Returns a Response to send to Yemot while the dialog goes on, or the chosen category id (maybe none). */
async function voiceCategory(q: URLSearchParams, scope?: string): Promise<{ res: Response } | { categoryId?: number }> {
  let categoryId: number | undefined;
  const wantCat = q.get("cat") ?? "";
  if (process.env.YEMOT_CAT_VOICE === "0") return { categoryId };
  if (!["1", "2"].includes(wantCat)) {
    return { res: await ask("לקביעת קטגוריה הקש 1, להמשך בלי קטגוריה הקש 2", "cat", 1, 1, "No") };
  }
  if (wantCat === "1") {
    let decided = false;
    for (let k = 0; k < 6 && !decided; k++) {
      const recKey = `crec${k}`;
      const rec = q.get(recKey) ?? "";
      if (!rec) return { res: reply(`read=${say("אמור אחרי הצליל את הקטגוריה")}=${recKey},no,record,/5/stt,,no,,,,5`) };
      const heard = await transcribe(rec);
      const hits = heard ? await matchCategories(heard, scope) : [];
      if (hits.length === 0) {
        const v = q.get(`cn${k}`) ?? "";
        if (!["1", "2"].includes(v)) {
          return { res: await ask("לא נמצאה קטגוריה מתאימה. להקלטה מחדש הקש 1, להמשך בלי קטגוריה הקש 2", `cn${k}`, 1, 1, "No") };
        }
        if (v === "2") decided = true;
        continue;
      }
      const v = q.get(`cs${k}`) ?? "";
      const menu = hits.map((h, idx) => `ל${h.name} הקש ${idx + 1}`).join(", ") + ", להקלטה מחדש הקש 0, להמשך בלי קטגוריה הקש 9";
      const okKeys = [...hits.map((_, idx) => String(idx + 1)), "0", "9"];
      if (!okKeys.includes(v)) return { res: await ask(menu, `cs${k}`, 1, 1, "No") };
      if (v === "9") decided = true;
      else if (v !== "0") {
        categoryId = hits[Number(v) - 1].id;
        decided = true;
      }
    }
    if (!decided) return { res: finish("אירעה שגיאה. נסה שוב") };
  }
  return { categoryId };
}

async function handleIncome(q: URLSearchParams, forceAnonymous = false) {
  try {
    const rawDonor = (q.get("donor") ?? "").replace(/\D/g, "");
    // "0" = an income by credit card with no name: straight to the secure clearing, recorded in הכנסות only.
    const anonymous = forceAnonymous || rawDonor === "0";
    const digits = normalizePhone(q.get("donor"));
    if (!anonymous && (!digits || digits.length < 9)) {
      return ask("הקש את מספר הטלפון של המשלם, ובסיום סולמית. להכנסה בכרטיס אשראי בלי שם הקש אפס וסולמית", "donor", 10, 1, "No");
    }
    const want = anonymous ? "" : (digits ?? "").slice(-9);
    const found = anonymous
      ? []
      : await prisma.$queryRaw<{ id: number }[]>`
      SELECT id FROM "Contact"
      WHERE right(regexp_replace(coalesce(phone, ''), '[^0-9]', '', 'g'), 9) = ${want}
         OR right(regexp_replace(coalesce(phone2, ''), '[^0-9]', '', 'g'), 9) = ${want}
      LIMIT 1`;
    const c = found[0] ? await prisma.contact.findUnique({ where: { id: found[0].id } }) : null;
    const payerName = c ? [c.firstName, c.lastName].filter(Boolean).join(" ") : "";

    const amount = Number(q.get("amount"));
    if (!q.get("amount") || !Number.isInteger(amount) || amount <= 0 || amount > 99999) {
      return ask(`${payerName ? `נמצא ${payerName}` : "המשלם אינו רשום באתר"}. הקש את הסכום, ובסיום סולמית`, "amount", 5);
    }
    const cur = CURRENCIES[q.get("currency") ?? ""];
    if (!cur) {
      return ask("לשקלים הקש 1, לדולר הקש 2, לאירו הקש 3, ללירות שטרלינג הקש 4, לדולר קנדי הקש 5, לפרנק שוויצרי הקש 6", "currency", 1, 1, "No");
    }
    if (anonymous) {
      const vc = await voiceCategory(q, "income");
      if ("res" in vc) return vc.res;
      try {
        await prisma.webhookLog.create({
          data: {
            entityType: "pending-card",
            status: "pending",
            payload: JSON.stringify({ callerPhone: q.get("ApiPhone") ?? "", contactId: null, income: true, amount, currency: cur.code, categoryId: vc.categoryId ?? null }),
          },
        });
      } catch {
        /* never block the hand-over */
      }
      return reply(`id_list_message=${say("מעביר לסליקה מאובטחת")}&go_to_folder=/5/90`);
    }
    const mv = q.get("method") ?? "";
    const m = ["1", "2", "3"].includes(mv) ? METHODS[mv] : undefined;
    if (!m) return ask("למזומן הקש 1, לשיק הקש 2, להעברה בנקאית הקש 3", "method", 1, 1, "No");

    const confirm = q.get("confirm");
    if (confirm === "2") return finish("הפעולה בוטלה");
    if (confirm !== "1") {
      return ask(`הכנסה ${amount} ${cur.name}, ${m.label}${payerName ? `, מאת ${payerName}` : ""}. לאישור הקש 1, לביטול הקש 2`, "confirm", 1, 1, "No");
    }

    const callId = (q.get("ApiCallId") ?? q.get("ApiYFCallId") ?? `${Date.now()}`).replace(/\W/g, "");
    const uniqNum = `Y${callId}`.slice(0, 19);
    if (await prisma.transaction.findFirst({ where: { uniqNum } })) return finish("הפעולה כבר נרשמה");

    const fx = await convertToIls(amount, cur.code);
    const comment = `הכנסה שהוקלדה בטלפון מאת ${payerName ? `${payerName}, ` : ""}טלפון ${digits}`;
    const obligation = await prisma.obligation.create({
      data: {
        kind: "income",
        contactId: null,
        chargeType: "onetime",
        recurringAmount: amount,
        currency: cur.code,
        exchangeRate: fx.exchangeRate,
        amountIls: fx.amountIls,
        numPayments: 1,
        startDate: new Date(),
        status: "finished",
        paymentMethod: m.kind,
        payerName: payerName || null,
        payerPhone: digits,
        comment,
      },
    });
    await prisma.transaction.create({
      data: {
        obligationId: obligation.id,
        contactId: null,
        source: "manual",
        uniqNum,
        amount,
        currency: cur.code,
        exchangeRate: fx.exchangeRate,
        amountIls: fx.amountIls,
        transactionDate: new Date(),
        payerName: payerName || undefined,
        transactionType: "debit",
        chargeOptionType: m.kind,
        statusCode: 4,
        statusText: "נרשם בטלפון",
        comment,
        kind: "income",
      },
    });
    return finish(`נרשמה הכנסה של ${amount} ${cur.name}. תודה`);
  } catch {
    return finish("אירעה שגיאה. לא נרשם דבר. נסה שוב");
  }
}

// Extension 5/6: an expense typed on the phone — amount, currency, optional category by voice, method, confirm.
// Recorded in הוצאות with no contact.
async function handleExpense(q: URLSearchParams) {
  try {
    const amount = Number(q.get("amount"));
    if (!q.get("amount") || !Number.isInteger(amount) || amount <= 0 || amount > 999999) {
      return ask("הקש את סכום ההוצאה, ובסיום סולמית", "amount", 6);
    }
    const cur = CURRENCIES[q.get("currency") ?? ""];
    if (!cur) {
      return ask("לשקלים הקש 1, לדולר הקש 2, לאירו הקש 3, ללירות שטרלינג הקש 4, לדולר קנדי הקש 5, לפרנק שוויצרי הקש 6", "currency", 1, 1, "No");
    }
    const vc = await voiceCategory(q, "expense");
    if ("res" in vc) return vc.res;
    const categoryId = vc.categoryId;
    const mv = q.get("method") ?? "";
    const m = ["1", "2", "3"].includes(mv) ? METHODS[mv] : undefined;
    if (!m) return ask("למזומן הקש 1, לשיק הקש 2, להעברה בנקאית הקש 3", "method", 1, 1, "No");
    const catRow = categoryId ? await prisma.category.findUnique({ where: { id: categoryId } }) : null;
    const confirm = q.get("confirm");
    if (confirm === "2") return finish("הפעולה בוטלה");
    if (confirm !== "1") {
      return ask(`הוצאה ${amount} ${cur.name}, ${m.label}${catRow ? `, ${catRow.category}` : ""}. לאישור הקש 1, לביטול הקש 2`, "confirm", 1, 1, "No");
    }
    const callId = (q.get("ApiCallId") ?? q.get("ApiYFCallId") ?? `${Date.now()}`).replace(/\W/g, "");
    const uniqNum = `Y${callId}`.slice(0, 19);
    if (await prisma.transaction.findFirst({ where: { uniqNum } })) return finish("הפעולה כבר נרשמה");
    const fx = await convertToIls(amount, cur.code);
    const comment = "הוצאה שהוקלדה בטלפון";
    const obligation = await prisma.obligation.create({
      data: {
        kind: "expense",
        contactId: null,
        categoryId: categoryId ?? null,
        chargeType: "onetime",
        recurringAmount: amount,
        currency: cur.code,
        exchangeRate: fx.exchangeRate,
        amountIls: fx.amountIls,
        numPayments: 1,
        startDate: new Date(),
        status: "finished",
        paymentMethod: m.kind,
        comment,
      },
    });
    await prisma.transaction.create({
      data: {
        obligationId: obligation.id,
        contactId: null,
        source: "manual",
        uniqNum,
        amount,
        currency: cur.code,
        exchangeRate: fx.exchangeRate,
        amountIls: fx.amountIls,
        transactionDate: new Date(),
        transactionType: "debit",
        chargeOptionType: m.kind,
        statusCode: 4,
        statusText: "נרשם בטלפון",
        comment,
        kind: "expense",
      },
    });
    return finish(`נרשמה הוצאה של ${amount} ${cur.name}. תודה`);
  } catch {
    return finish("אירעה שגיאה. לא נרשם דבר. נסה שוב");
  }
}

// Extension 5/4: read-only — say what the site shows for a phone number: paid, total commitments,
// still owed, failed (same rules as the contact card summary, all in shekels).
const PASSED = new Set([0, 4, 11, 22]);
const FAILED = new Set([5, 6, 7, 9, 14, 15, 16, 23]);
async function handleInfo(q: URLSearchParams) {
  try {
    let contact: Prisma.ContactGetPayload<{ include: { obligations: true; transactions: true } }> | null = null;
    for (let i = 0; i < 6 && !contact; i++) {
      const key = i === 0 ? "donor" : `donor${i}`;
      const digits = normalizePhone(q.get(key));
      if (!digits || digits.length < 9) {
        return ask(i === 0 ? "הקש את מספר הטלפון, ובסיום סולמית" : "התורם לא נמצא. הקש שוב את מספר הטלפון, ובסיום סולמית", key, 10, 9, "No");
      }
      const want = digits.slice(-9);
      const found = await prisma.$queryRaw<{ id: number }[]>`
        SELECT id FROM "Contact"
        WHERE right(regexp_replace(coalesce(phone, ''), '[^0-9]', '', 'g'), 9) = ${want}
           OR right(regexp_replace(coalesce(phone2, ''), '[^0-9]', '', 'g'), 9) = ${want}
        LIMIT 1`;
      if (found[0]) {
        contact = await prisma.contact.findUnique({
          where: { id: found[0].id },
          include: { obligations: true, transactions: true },
        });
      }
    }
    if (!contact) return finish("אירעה שגיאה. נסה שוב");
    const ils = (t: { amountIls: unknown; amount: unknown }) => Number(t.amountIls ?? t.amount);
    const passed = (t: { statusCode: number | null }) => t.statusCode != null && PASSED.has(t.statusCode);
    let committed = 0;
    let debt = 0;
    for (const o of contact.obligations) {
      if (o.status === "cancelled") continue;
      if (o.chargeType !== "onetime" && (o.numPayments === 9999 || o.numPayments === 999)) continue; // ongoing: no fixed total
      const amt = o.currency === 1 ? Number(o.recurringAmount) : Number(o.amountIls ?? o.recurringAmount);
      const total = o.chargeType === "installments" ? amt : amt * (o.chargeType === "onetime" ? 1 : o.numPayments);
      const paid = contact.transactions.filter((t) => t.obligationId === o.id && passed(t)).reduce((x, t) => x + ils(t), 0);
      committed += total;
      debt += Math.max(0, total - paid);
    }
    const collected = contact.transactions.filter(passed).reduce((x, t) => x + ils(t), 0);
    const failed = contact.transactions
      .filter((t) => !passed(t) && (/סירוב|נדח|נכשל|בוטל/.test(t.statusText ?? "") || (t.statusCode != null && FAILED.has(t.statusCode))))
      .reduce((x, t) => x + ils(t), 0);
    const name = [contact.firstName, contact.lastName].filter(Boolean).join(" ") || "התורם";
    const r = (n: number) => Math.round(n);
    return finish(`${name}. שולם ${r(collected)} שקלים. סך ההתחייבויות ${r(committed)} שקלים. נשאר לתשלום ${r(debt)} שקלים. לא עבר ${r(failed)} שקלים`);
  } catch {
    return finish("אירעה שגיאה. נסה שוב");
  }
}

export async function GET(req: Request) {
  const q = new URL(req.url).searchParams;
  await refreshRecordings();
  const secret = process.env.YEMOT_TX_KEY;
  if (!secret || q.get("key") !== secret) return finish("השלוחה אינה מורשית");
  if (!allowedCaller(q.get("ApiPhone"))) return finish("המספר שלך אינו מורשה לבצע פעולה זו");

  if (q.get("mode") === "income") return handleIncome(q);
  if (q.get("mode") === "incomecard") return handleIncome(q, true);
  if (q.get("mode") === "info") return handleInfo(q);
  if (q.get("mode") === "expense") return handleExpense(q);

  try {
    // 1) donor by phone. When the number is unknown the caller may add a new contact, typing the
    // name on the phone keys. Each retry asks under a fresh name (donor1, donor2…) so an old
    // answer is never mistaken for a new one.
    type DonorWithCards = Prisma.ContactGetPayload<{ include: { creditCards: true } }>;
    let contact: DonorWithCards | null = null;
    let justCreated = false;
    for (let i = 0; i < 6 && !contact; i++) {
      const key = i === 0 ? "donor" : `donor${i}`;
      const donorDigits = normalizePhone(q.get(key));
      if (!donorDigits || donorDigits.length < 9) {
        return ask("הקש את מספר הטלפון של התורם, ובסיום סולמית", key, 10, 9, "No");
      }
      // Phones are stored in many shapes (055-1234567, +972…, spaces), so compare normalized digits.
      const want = donorDigits.slice(-9);
      const found = await prisma.$queryRaw<{ id: number }[]>`
        SELECT id FROM "Contact"
        WHERE right(regexp_replace(coalesce(phone, ''), '[^0-9]', '', 'g'), 9) = ${want}
           OR right(regexp_replace(coalesce(phone2, ''), '[^0-9]', '', 'g'), 9) = ${want}
        LIMIT 1`;
      if (found[0]) {
        contact = await prisma.contact.findUnique({
          where: { id: found[0].id },
          include: { creditCards: { orderBy: [{ isDefault: "desc" }, { id: "asc" }] } },
        });
        break;
      }
      const nf = q.get(`nf${i}`) ?? "";
      if (!["0", "1", "2"].includes(nf)) {
        return ask(
          "התורם לא נמצא. להוספת איש קשר חדש הקש 1, להקשת מספר אחר הקש 2, לתפריט הראשי הקש 0",
          `nf${i}`,
          1,
          1,
          "No",
        );
      }
      if (nf === "0") return reply("go_to_folder=/");
      if (nf === "2") continue;
      // Name typed as numbers: each letter = its place in the alphabet (א=1 … ת=22), "*" after every
      // letter, "0" between first and last name, "#" to finish. Asked again (fresh key) until confirmed.
      let first = "";
      let last = "";
      let confirmed = false;
      for (let k = 0; k < 6 && !confirmed; k++) {
        const nk = `nm${i}_${k}`;
        const raw = q.get(nk);
        if (raw === null || raw === "") {
          return ask(NAME_PROMPT, nk, 60, 1, "No");
        }
        const parsed = decodeName(raw);
        if (!parsed.first) return ask(`לא הובן. ${NAME_PROMPT}`, `${nk}x`, 60, 1, "No");
        const ok = q.get(`nmok${i}_${k}`) ?? "";
        if (ok === "1") {
          first = parsed.first;
          last = parsed.last;
          confirmed = true;
        } else if (ok === "2") {
          continue;
        } else {
          return ask(
            `השם ${[parsed.first, parsed.last].filter(Boolean).join(" ")}. לאישור הקש 1, להקלדה מחדש הקש 2`,
            `nmok${i}_${k}`,
            1,
            1,
            "No",
          );
        }
      }
      if (!confirmed) return finish("אירעה שגיאה. נסה שוב");
      contact = await prisma.contact.create({
        data: { firstName: first, lastName: last || null, phone: donorDigits },
        include: { creditCards: true },
      });
      justCreated = true;
    }
    if (!contact) return finish("אירעה שגיאה. נסה שוב");
    const donorName = [contact.firstName, contact.lastName].filter(Boolean).join(" ") || "התורם";

    // 2) method FIRST: a new card goes straight to the secure clearing (amount is typed once, there). After "back" from the no-card menu the question is asked again under a
    // fresh name (method1, method2…) so an old answer can never be mistaken for the new one.
    const card = contact.creditCards.find((c) => c.token && !looksLikeCardNumber(c.token));
    const methodMenu = card
      ? "למזומן הקש 1, לשיק הקש 2, להעברה בנקאית הקש 3, לכרטיס אשראי שמור הקש 4" + (NEW_CARD_BY_PHONE ? ", לכרטיס אשראי חדש הקש 5" : "")
      : "למזומן הקש 1, לשיק הקש 2, להעברה בנקאית הקש 3, לכרטיס אשראי הקש 4" + (NEW_CARD_BY_PHONE ? ", לכרטיס אשראי חדש הקש 5" : "");
    let m: (typeof METHODS)[string] | undefined;
    for (let i = 0; i < 10 && !m; i++) {
      const key = i === 0 ? "method" : `method${i}`;
      const v = q.get(key) ?? "";
      if (!(v in METHODS) && !(v === "5" && NEW_CARD_BY_PHONE)) return ask(methodMenu, key, 1, 1, "No");
      if (v === "5" && NEW_CARD_BY_PHONE) {
        const vc = await voiceCategory(q);
        if ("res" in vc) return vc.res;
        return await sendCardLink(contact, q, 0, 1, vc.categoryId);
      }
      if (v === "4" && !card) {
        const nc = q.get(`nc${i}`) ?? "";
        if (!["0", ...(NEW_CARD_BY_PHONE ? ["1"] : []), "2"].includes(nc)) {
          return ask(
            NEW_CARD_BY_PHONE
              ? "לתורם אין כרטיס אשראי שמור. להוספת כרטיס הקש 1, לחזרה לתפריט הקודם הקש 2, לתפריט הראשי הקש 0"
              : "לתורם אין כרטיס אשראי שמור. לחזרה לתפריט הקודם הקש 2, לתפריט הראשי הקש 0",
            `nc${i}`,
            1,
            1,
            "No",
          );
        }
        if (nc === "0") return reply("go_to_folder=/");
        if (nc === "1") {
          const vc = await voiceCategory(q);
          if ("res" in vc) return vc.res;
          return await sendCardLink(contact, q, 0, 1, vc.categoryId);
        }
        continue; // 2 = back: ask the method again
      }
      m = METHODS[v];
    }
    if (!m) return finish("אירעה שגיאה. נסה שוב");

    // 3) amount (whole units of the chosen currency)
    const amount = Number(q.get("amount"));
    if (!q.get("amount") || !Number.isInteger(amount) || amount <= 0 || amount > 99999) {
      return ask(`${justCreated ? "נוסף איש קשר" : "נמצא"} ${donorName}. הקש את הסכום, ובסיום סולמית`, "amount", 5);
    }

    // 2b) currency
    const cur = CURRENCIES[q.get("currency") ?? ""];
    if (!cur) {
      return ask("לשקלים הקש 1, לדולר הקש 2, לאירו הקש 3, ללירות שטרלינג הקש 4, לדולר קנדי הקש 5, לפרנק שוויצרי הקש 6", "currency", 1, 1, "No");
    }

    // 2c) optional category, chosen by voice
    const vc = await voiceCategory(q);
    if ("res" in vc) return vc.res;
    const categoryId = vc.categoryId;

    // 3b) saved card: single charge, installments, or a standing order (הוראת קבע)
    let plan: "single" | "installments" | "hok" = "single";
    let planN = 1;
    if (m.kind === "credit") {
      const pt = q.get("ptype") ?? "";
      if (!["1", "2", "3"].includes(pt)) {
        return ask("לחיוב רגיל הקש 1, לתשלומים הקש 2, להוראת קבע חודשית הקש 3", "ptype", 1, 1, "No");
      }
      if (pt === "2") {
        const n = Number(q.get("pn"));
        if (!q.get("pn") || !Number.isInteger(n) || n < 2 || n > 99) {
          return ask("הקש את מספר התשלומים, ובסיום סולמית", "pn", 2, 1, "Number");
        }
        plan = "installments";
        planN = n;
      } else if (pt === "3") {
        const raw = q.get("pm") ?? "";
        if (!/^\d{1,3}$/.test(raw)) {
          return ask("הקש את מספר החודשים להוראת הקבע. להוראה ללא הגבלה הקש אפס, ובסיום סולמית", "pm", 3, 1, "Number");
        }
        plan = "hok";
        planN = Number(raw) === 0 ? 9999 : Number(raw);
      }
    }
    const planText =
      plan === "installments"
        ? `${amount} ${cur.name} ב ${planN} תשלומים`
        : plan === "hok"
          ? `הוראת קבע ${amount} ${cur.name} לחודש, ${planN === 9999 ? "ללא הגבלה" : `${planN} חודשים`}`
          : `${amount} ${cur.name}`;

    // 4) confirm
    const confirm = q.get("confirm");
    if (confirm === "2") return finish("הפעולה בוטלה");
    if (confirm !== "1") {
      return ask(
        `${planText}, ${m.label}, ${donorName}. לאישור הקש 1, לביטול הקש 2`,
        "confirm",
        1,
        1,
        "No",
      );
    }

    // 5) execute (idempotent per call id)
    const callId = (q.get("ApiCallId") ?? q.get("ApiYFCallId") ?? `${Date.now()}`).replace(/\W/g, "");
    const uniqNum = `Y${callId}`.slice(0, 19);
    if (await prisma.transaction.findFirst({ where: { uniqNum } })) return finish("הפעולה כבר נרשמה");

    let kesherNum: string | undefined;
    let authNum: string | undefined;
    let oblRef: string | undefined;
    let hokDeclinedFirst = false;
    if (m.kind === "credit" && card) {
      const res = await kesher.sendTransaction({
        amount,
        currency: cur.code,
        uniqNum,
        token: card.token,
        cardExpiry: card.expiry ?? undefined,
        creditType: plan === "hok" ? 10 : undefined,
        numPayments: plan === "single" ? undefined : planN,
        comment: "חיוב טלפוני",
        firstName: contact.firstName ?? undefined,
        lastName: contact.lastName ?? undefined,
        tz: contact.tz ?? undefined,
        phone: contact.phone ?? undefined,
        mail: contact.email ?? undefined,
      } as Parameters<typeof kesher.sendTransaction>[0]);
      const d = (res.data ?? res.raw ?? {}) as Record<string, unknown>;
      kesherNum = d.NumTransaction != null ? String(d.NumTransaction) : undefined;
      authNum = (d.AuthNum ?? d.OKNum ?? d.AuthCode) != null ? String(d.AuthNum ?? d.OKNum ?? d.AuthCode) : undefined;
      oblRef = d.ObligationReference != null && String(d.ObligationReference) !== "0" ? String(d.ObligationReference) : undefined;
      hokDeclinedFirst = plan === "hok" && !!oblRef && !res.mock && !authNum;
      if (!res.ok || (!res.mock && !authNum && !hokDeclinedFirst)) return finish("החיוב נדחה. לא נרשם דבר");
    }

    const fx = await convertToIls(amount, cur.code);
    const obligation = await prisma.obligation.create({
      data: {
        kind: "income",
        contactId: contact.id,
        chargeType: plan === "single" ? "onetime" : plan === "installments" ? "installments" : "recurring",
        recurringAmount: amount,
        currency: cur.code,
        exchangeRate: fx.exchangeRate,
        amountIls: fx.amountIls,
        numPayments: plan === "single" ? 1 : planN,
        chargeDay: plan === "hok" ? new Date().getDate() : null,
        creditCardId: m.kind === "credit" && card ? card.id : null,
        categoryId: categoryId ?? null,
        kesherObligationReference: oblRef ?? undefined,
        startDate: new Date(),
        status: "active",
        paymentMethod: m.kind,
        comment: plan === "single" ? "הוקלד בטלפון" : plan === "hok" ? "הוקלד בטלפון - הוראת קבע" : "הוקלד בטלפון - תשלומים",
      },
    });
    await prisma.transaction.create({
      data: {
        obligationId: obligation.id,
        contactId: contact.id,
        source: m.kind === "credit" ? "api" : "manual",
        kesherNumTransaction: kesherNum ?? null,
        uniqNum,
        amount,
        currency: cur.code,
        exchangeRate: fx.exchangeRate,
        amountIls: fx.amountIls,
        transactionDate: new Date(),
        transactionType: "debit",
        chargeOptionType: m.kind === "credit" ? "credit" : m.kind,
        statusCode: hokDeclinedFirst ? null : 4,
        statusText: hokDeclinedFirst ? "סירוב" : m.kind === "credit" ? "עבר בהצלחה" : "נרשם בטלפון",
        cardLast4: m.kind === "credit" ? card?.last4 ?? undefined : undefined,
        cardExpiry: m.kind === "credit" ? card?.expiry ?? undefined : undefined,
        authNum,
        comment: `הוקלד בטלפון מ-${normalizePhone(q.get("ApiPhone")) ?? ""}`,
        kind: "income",
      },
    });
    if (hokDeclinedFirst) return finish("הוראת הקבע נוצרה אך החיוב הראשון נדחה. בדוק באתר");
    if (plan === "hok") return finish(`נוצרה הוראת קבע של ${amount} ${cur.name} לחודש מאת ${donorName}. תודה`);
    if (plan === "installments") return finish(`נרשם חיוב של ${amount} ${cur.name} ב ${planN} תשלומים מאת ${donorName}. תודה`);
    // Money that comes in from a contact who has an open debt is taken OFF that debt (oldest first).
    let offDebt = 0;
    if (plan === "single" && cur.code === 1) {
      try {
        offDebt = await applyShellToDebts(obligation.id, contact.id, undefined, { force: true });
      } catch {
        /* nothing to apply — the payment stays as recorded */
      }
    }
    if (offDebt > 0) return finish(`נרשמו ${amount} ${cur.name} מאת ${donorName}. הסכום ירד מהחוב. תודה`);
    return finish(`נרשמו ${amount} ${cur.name} מאת ${donorName}. תודה`);
  } catch {
    return finish("אירעה שגיאה. לא נרשם דבר. נסה שוב");
  }
}
