import { prisma } from "@/lib/prisma";
import { CURRENCY_CODE } from "@/lib/constants";

const SYMBOLS = ["USD", "EUR", "GBP", "CAD"];

/** Fetch today's rates (foreign -> ILS) from a free API and upsert them. */
export async function fetchAndStoreRates(): Promise<{ ok: boolean; updated: number; message?: string }> {
  try {
    // frankfurter.app: 1 ILS = rates[X] units of X → invert to get X -> ILS.
    const url = `https://api.frankfurter.app/latest?from=ILS&to=${SYMBOLS.join(",")}`;
    const res = await fetch(url, { signal: AbortSignal.timeout(15000) });
    if (!res.ok) return { ok: false, updated: 0, message: `HTTP ${res.status}` };
    const data = (await res.json()) as { date?: string; rates?: Record<string, number> };
    const rates = data.rates ?? {};
    const date = data.date ? new Date(data.date) : new Date();
    let updated = 0;
    for (const code of SYMBOLS) {
      const perIls = rates[code];
      if (!perIls || perIls <= 0) continue;
      const rateToIls = 1 / perIls; // ILS per 1 unit of `code`
      await prisma.currencyRate.upsert({
        where: { code },
        create: { code, rateToIls, date },
        update: { rateToIls, date },
      });
      updated++;
    }
    return { ok: true, updated };
  } catch (e) {
    return { ok: false, updated: 0, message: e instanceof Error ? e.message : "fetch error" };
  }
}

const histCache = new Map<string, number>();

/** ILS per 1 unit of `code` on a past day (ECB reference rate via frankfurter; weekends use the last business day). */
async function historicalRate(code: string, day: string): Promise<number | null> {
  const key = `${code}|${day}`;
  const hit = histCache.get(key);
  if (hit) return hit;
  try {
    const res = await fetch(`https://api.frankfurter.app/${day}?from=${code}&to=ILS`, { signal: AbortSignal.timeout(8000) });
    if (!res.ok) return null;
    const rate = ((await res.json()) as { rates?: Record<string, number> }).rates?.ILS;
    if (!rate || rate <= 0) return null;
    histCache.set(key, rate);
    return rate;
  } catch {
    return null;
  }
}

/**
 * Convert an amount in a numeric currency code to ILS. With a `date` more than a day in the past, the rate of THAT
 * day is used (so recording last half-year's $100 gives that day's ₪ value); otherwise — or if the historical rate
 * can't be fetched — the stored current rate.
 */
export async function convertToIls(
  amount: number,
  currencyNum: number,
  date?: Date | string | null,
): Promise<{ exchangeRate: number | null; amountIls: number | null }> {
  const code = CURRENCY_CODE[currencyNum] ?? "ILS";
  if (code === "ILS") return { exchangeRate: 1, amountIls: amount };
  if (date) {
    const d = new Date(date);
    if (!Number.isNaN(d.getTime()) && Date.now() - d.getTime() > 36 * 3600 * 1000) {
      const rate = await historicalRate(code, d.toISOString().slice(0, 10));
      if (rate) return { exchangeRate: rate, amountIls: Math.round(amount * rate * 100) / 100 };
    }
  }
  const row = await prisma.currencyRate.findUnique({ where: { code } });
  if (!row) return { exchangeRate: null, amountIls: null };
  const rate = Number(row.rateToIls);
  return { exchangeRate: rate, amountIls: amount * rate };
}
