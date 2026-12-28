import { prisma } from "@/lib/prisma";

// Voice choice of a category on the phone line (ext 5/1): the donor's recording is transcribed by the
// line's own speech recognition (a Cloudflare Worker, GET /ext5-stt?f=<recording path>, protected by the
// shared YEMOT_TX_KEY), then the words are fuzzy-matched against the category names.

const STT_URL = process.env.YEMOT_STT_URL || "https://kav-hatzbaa.ths4154423.workers.dev/ext5-stt";

/** Transcribe a Yemot recording path (e.g. "5/stt/003.wav"). Cached in WebhookLog so later calls of the same
 *  phone conversation don't transcribe again. Returns "" when nothing was recognised. */
export async function transcribe(path: string): Promise<string> {
  const f = "/" + path.replace(/^\/+/, "").replace(/\.(wav|WAV)$/, "");
  const cached = await prisma.webhookLog.findFirst({
    where: { entityType: "stt-cache", error: f },
    orderBy: { id: "desc" },
  });
  if (cached) return cached.payload;
  const key = process.env.YEMOT_TX_KEY ?? "";
  let text = "";
  try {
    const res = await fetch(`${STT_URL}?f=${encodeURIComponent(f)}`, {
      headers: { "X-Tx-Key": key },
      signal: AbortSignal.timeout(12000),
    });
    if (res.ok) {
      const raw = (await res.text()).trim();
      try {
        const j = JSON.parse(raw) as { text?: string; error?: string };
        text = j.error ? "" : (j.text ?? "").trim();
      } catch {
        text = raw;
      }
    }
  } catch {
    text = "";
  }
  if (!text) return "";
  await prisma.webhookLog.create({ data: { entityType: "stt-cache", status: "done", error: f, payload: text } }).catch(() => {});
  return text;
}

const norm = (s: string) =>
  s
    .replace(/["'״׳]/g, "")
    .replace(/[^\u05D0-\u05EA0-9 ]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
const STOP = new Set(["של", "את", "על", "ה", "לא", "יש", "אני", "זה"]);

/** The categories whose name best matches what was said — up to 3, best first. */
export async function matchCategories(spoken: string, scope?: string): Promise<{ id: number; name: string }[]> {
  const words = norm(spoken)
    .split(" ")
    .filter((w) => w.length >= 2 && !STOP.has(w));
  if (words.length === 0) return [];
  const cats = await prisma.category.findMany({
    where: scope ? { scopes: { has: scope } } : undefined,
    select: { id: true, category: true, mainCategory: true },
  });
  const scored = cats
    .map((c) => {
      const hay = norm(`${c.category} ${c.mainCategory}`);
      const hayWords = hay.split(" ");
      let score = 0;
      for (const w of words) {
        if (hayWords.includes(w)) score += 3;
        else if (hay.includes(w)) score += 2;
        else if (w.length >= 3 && hayWords.some((h) => h.length >= 3 && (h.startsWith(w.slice(0, 3)) || w.startsWith(h.slice(0, 3))))) score += 1;
      }
      return { id: c.id, name: c.category, score };
    })
    .filter((c) => c.score > 0)
    .sort((a, b) => b.score - a.score || a.name.length - b.name.length);
  return scored.slice(0, 3).map(({ id, name }) => ({ id, name }));
}
