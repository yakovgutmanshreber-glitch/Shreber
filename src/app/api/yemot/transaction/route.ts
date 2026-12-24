import { prisma } from "@/lib/prisma";
import { kesher, looksLikeCardNumber } from "@/lib/kesher/client";
import { normalizePhone } from "@/lib/yemot/sync";
import { convertToIls } from "@/lib/currency";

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
const ask = (prompt: string, name: string, max: number, min = 1, type: "Number" | "Digits" | "No" = "Number") =>
  reply(`read=${say(prompt)}=${name},no,${max},${min},10,${type},no,no,no`);

function allowedCaller(phone: string | null): boolean {
  const list = (process.env.YEMOT_TX_PHONES ?? "")
    .split(",")
    .map((p) => normalizePhone(p.trim()))
    .filter(Boolean);
  const n = normalizePhone(phone);
  return !!n && list.includes(n);
}

export async function GET(req: Request) {
  const q = new URL(req.url).searchParams;
  const secret = process.env.YEMOT_TX_KEY;
  if (!secret || q.get("key") !== secret) return finish("השלוחה אינה מורשית");
  if (!allowedCaller(q.get("ApiPhone"))) return finish("המספר שלך אינו מורשה לבצע פעולה זו");

  try {
    // 1) donor by phone
    const donorDigits = normalizePhone(q.get("donor"));
    if (!donorDigits) return ask("הקש את מספר הטלפון של התורם, ובסיום סולמית", "donor", 10, 9, "Digits");
    // Phones are stored in many shapes (055-1234567, +972…, spaces), so compare normalized digits.
    const want = donorDigits.slice(-9);
    const found = await prisma.$queryRaw<{ id: number }[]>`
      SELECT id FROM "Contact"
      WHERE right(regexp_replace(coalesce(phone, ''), '[^0-9]', '', 'g'), 9) = ${want}
         OR right(regexp_replace(coalesce(phone2, ''), '[^0-9]', '', 'g'), 9) = ${want}
      LIMIT 1`;
    const hit = found[0];
    const contact = hit
      ? await prisma.contact.findUnique({
          where: { id: hit.id },
          include: { creditCards: { orderBy: [{ isDefault: "desc" }, { id: "asc" }] } },
        })
      : null;
    if (!contact) return ask("התורם לא נמצא. הקש שוב את מספר הטלפון, ובסיום סולמית", "donor", 10, 9, "Digits");
    const donorName = [contact.firstName, contact.lastName].filter(Boolean).join(" ") || "התורם";

    // 2) amount (whole units of the chosen currency)
    const amount = Number(q.get("amount"));
    if (!q.get("amount") || !Number.isInteger(amount) || amount <= 0 || amount > 99999) {
      return ask(`נמצא ${donorName}. הקש את הסכום, ובסיום סולמית`, "amount", 5);
    }

    // 2b) currency
    const cur = CURRENCIES[q.get("currency") ?? ""];
    if (!cur) {
      return ask("לשקלים הקש 1, לדולר הקש 2, לאירו הקש 3, ללירות שטרלינג הקש 4, לדולר קנדי הקש 5, לפרנק שוויצרי הקש 6", "currency", 1, 1, "No");
    }

    // 3) method
    const m = METHODS[q.get("method") ?? ""];
    const card = contact.creditCards.find((c) => c.token && !looksLikeCardNumber(c.token));
    if (!m || (m.kind === "credit" && !card)) {
      const cardOpt = card ? " לכרטיס אשראי שמור הקש 4." : "";
      return ask(`למזומן הקש 1, לשיק הקש 2, להעברה בנקאית הקש 3.${cardOpt}`, "method", 1, 1, "No");
    }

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
