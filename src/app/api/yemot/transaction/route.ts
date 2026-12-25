import { prisma } from "@/lib/prisma";
import { kesher, looksLikeCardNumber } from "@/lib/kesher/client";
import { normalizePhone } from "@/lib/yemot/sync";
import { convertToIls } from "@/lib/currency";
import { sendMail } from "@/lib/mail";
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

const say = (t: string) => `t-${t.replace(/[\u0022\u0027\u05F3\u05F4]/g, "").replace(/[^\u05D0-\u05EA0-9 ]/g, " ").replace(/\s+/g, " ").trim()}`;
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

// A new card is never typed on the phone. Instead Kesher's secure hosted page is linked and
// mailed (to the donor when he has an e-mail, otherwise to the operator); the donor types the
// card there and only a token comes back to the site.
// TEMPORARILY DISABLED: adding a card by phone says "error" for now (the e-mailed secure-link flow
// is kept below as sendCardLinkByMail and can be switched back on).
async function sendCardLink(_contact: unknown) {
  void _contact;
  void sendCardLinkByMail;
  return finish("שגיאה. הוספת כרטיס אינה זמינה כרגע");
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

export async function GET(req: Request) {
  const q = new URL(req.url).searchParams;
  const secret = process.env.YEMOT_TX_KEY;
  if (!secret || q.get("key") !== secret) return finish("השלוחה אינה מורשית");
  if (!allowedCaller(q.get("ApiPhone"))) return finish("המספר שלך אינו מורשה לבצע פעולה זו");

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

    // 2) amount (whole units of the chosen currency)
    const amount = Number(q.get("amount"));
    if (!q.get("amount") || !Number.isInteger(amount) || amount <= 0 || amount > 99999) {
      return ask(`${justCreated ? "נוסף איש קשר" : "נמצא"} ${donorName}. הקש את הסכום, ובסיום סולמית`, "amount", 5);
    }

    // 2b) currency
    const cur = CURRENCIES[q.get("currency") ?? ""];
    if (!cur) {
      return ask("לשקלים הקש 1, לדולר הקש 2, לאירו הקש 3, ללירות שטרלינג הקש 4, לדולר קנדי הקש 5, לפרנק שוויצרי הקש 6", "currency", 1, 1, "No");
    }

    // 3) method. After "back" from the no-card menu the question is asked again under a
    // fresh name (method1, method2…) so an old answer can never be mistaken for the new one.
    const card = contact.creditCards.find((c) => c.token && !looksLikeCardNumber(c.token));
    const methodMenu = card
      ? "למזומן הקש 1, לשיק הקש 2, להעברה בנקאית הקש 3, לכרטיס אשראי שמור הקש 4, לכרטיס אשראי חדש הקש 5"
      : "למזומן הקש 1, לשיק הקש 2, להעברה בנקאית הקש 3, לכרטיס אשראי הקש 4";
    let m: (typeof METHODS)[string] | undefined;
    for (let i = 0; i < 10 && !m; i++) {
      const key = i === 0 ? "method" : `method${i}`;
      const v = q.get(key) ?? "";
      if (!(v in METHODS) && v !== "5") return ask(methodMenu, key, 1, 1, "No");
      if (v === "5") return await sendCardLink(contact);
      if (v === "4" && !card) {
        const nc = q.get(`nc${i}`) ?? "";
        if (!["0", "1", "2"].includes(nc)) {
          return ask(
            "לתורם אין כרטיס אשראי שמור. להוספת כרטיס הקש 1, לחזרה לתפריט הקודם הקש 2, לתפריט הראשי הקש 0",
            `nc${i}`,
            1,
            1,
            "No",
          );
        }
        if (nc === "0") return reply("go_to_folder=/");
        if (nc === "1") return await sendCardLink(contact);
        continue; // 2 = back: ask the method again
      }
      m = METHODS[v];
    }
    if (!m) return finish("אירעה שגיאה. נסה שוב");

    // 4) confirm
    const confirm = q.get("confirm");
    if (confirm === "2") return finish("הפעולה בוטלה");
    if (confirm !== "1") {
      return ask(
        `${amount} ${cur.name}, ${m.label}, ${donorName}. לאישור הקש 1, לביטול הקש 2`,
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
    if (m.kind === "credit" && card) {
      const res = await kesher.sendTransaction({
        amount,
        currency: cur.code,
        uniqNum,
        token: card.token,
        cardExpiry: card.expiry ?? undefined,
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
      if (!res.ok || (!res.mock && !authNum)) return finish("החיוב נדחה. לא נרשם דבר");
    }

    const fx = await convertToIls(amount, cur.code);
    const obligation = await prisma.obligation.create({
      data: {
        kind: "income",
        contactId: contact.id,
        chargeType: "onetime",
        recurringAmount: amount,
        currency: cur.code,
        exchangeRate: fx.exchangeRate,
        amountIls: fx.amountIls,
        numPayments: 1,
        startDate: new Date(),
        status: "active",
        paymentMethod: m.kind,
        comment: "הוקלד בטלפון",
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
        statusCode: 4,
        statusText: m.kind === "credit" ? "עבר בהצלחה" : "נרשם בטלפון",
        cardLast4: m.kind === "credit" ? card?.last4 ?? undefined : undefined,
        cardExpiry: m.kind === "credit" ? card?.expiry ?? undefined : undefined,
        authNum,
        comment: `הוקלד בטלפון מ-${normalizePhone(q.get("ApiPhone")) ?? ""}`,
        kind: "income",
      },
    });
    return finish(`נרשמו ${amount} ${cur.name} מאת ${donorName}. תודה`);
  } catch {
    return finish("אירעה שגיאה. לא נרשם דבר. נסה שוב");
  }
}
