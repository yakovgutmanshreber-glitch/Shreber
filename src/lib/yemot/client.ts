// Yemot HaMashiach (call2all) API client — read recordings from an extension.
// Auth: Login(username,password) -> token (valid ~60 min); every call needs it.
// Docs: https://www.call2all.co.il/ym/api/<Function>

const BASE = "https://www.call2all.co.il/ym/api";

export class YemotConfigError extends Error {}

function creds() {
  const username = process.env.YEMOT_USERNAME;
  const password = process.env.YEMOT_PASSWORD;
  if (!username || !password) {
    throw new YemotConfigError("נדרשים YEMOT_USERNAME / YEMOT_PASSWORD (הגדר ב-Vercel).");
  }
  return { username, password };
}

/** The recording extension callers dial. */
export function recordingsExt(): string {
  return process.env.YEMOT_RECORDINGS_EXT || "6";
}

/**
 * The ivr2 folder that holds ONLY this system's recordings. Extension 6 is a
 * single-digit `type=record` line (reachable straight from the main menu, unlike
 * two-digit ext 66 which the entry flow intercepted) whose `folder_move=6/1`
 * routes every recording into the dedicated `ivr2:/6/1` folder, as `000.wav,
 * 001.wav …` carrying the caller `phone`. That folder is exclusive to ext 6, so
 * everything in it is a real ext-6 recording. Override with YEMOT_RECORDINGS_PATH.
 */
export function recordingsPath(): string {
  return process.env.YEMOT_RECORDINGS_PATH || "6/1";
}

// Cache the login token in-memory (per server instance).
let cached: { token: string; expires: number } | null = null;

async function getToken(force = false): Promise<string> {
  if (!force && cached && cached.expires > Date.now()) return cached.token;
  const { username, password } = creds();
  const res = await raw("Login", { username, password });
  if (res.responseStatus !== "OK" || !res.token) {
    throw new Error(res.message ?? "התחברות לימות נכשלה");
  }
  cached = { token: res.token, expires: Date.now() + 50 * 60 * 1000 };
  return res.token;
}

async function raw(fn: string, params: Record<string, string>): Promise<Record<string, unknown> & { responseStatus?: string; message?: string; token?: string }> {
  const qs = new URLSearchParams(params).toString();
  const r = await fetch(`${BASE}/${fn}?${qs}`, { signal: AbortSignal.timeout(30_000) });
  const t = await r.text();
  try {
    return JSON.parse(t);
  } catch {
    return { responseStatus: "ERROR", message: t.slice(0, 200) };
  }
}

/** Call an API function with the session token, retrying once on an auth failure. */
async function call(fn: string, params: Record<string, string> = {}): Promise<Record<string, unknown> & { responseStatus?: string; message?: string }> {
  let res = await raw(fn, { ...params, token: await getToken() });
  if (res.responseStatus === "ERROR" && /token|login|session/i.test(String(res.message ?? ""))) {
    res = await raw(fn, { ...params, token: await getToken(true) });
  }
  return res;
}

export interface YemotRecording {
  name: string;
  uniqueId: string;
  size: number;
  duration: number;
  durationStr: string;
  date: string; // DD/MM/YYYY HH:MM (as Yemot sends)
  title: string | null; // meta.title if set
  caller: string | null; // caller id / source phone if present
}

/** List the AUDIO recordings in the recordings folder (ivr2:/<recordingsPath>). */
export async function listRecordings(path = recordingsPath()): Promise<YemotRecording[]> {
  const res = await call("GetIVR2Dir", { path: `ivr2:/${path}` });
  if (res.responseStatus !== "OK") throw new Error(res.message ?? "שליפת ההקלטות מימות נכשלה");
  const files = (res.files as Record<string, unknown>[] | undefined) ?? [];
  return files
    .filter((f) => f.fileType === "AUDIO" || /\.(wav|mp3)$/i.test(String(f.name)))
    .map((f) => {
      const meta = (f.meta as { title?: string } | undefined) ?? {};
      return {
        name: String(f.name),
        uniqueId: String(f.uniqueId ?? f.name),
        size: Number(f.size ?? 0),
        duration: Number(f.duration ?? 0),
        durationStr: String(f.durationStr ?? ""),
        date: String(f.date ?? f.mtime ?? ""),
        title: meta.title ?? null,
        caller:
          (f.callerId as string) ??
          (f.phone as string) ??
          (meta as Record<string, string>).phone ??
          null,
      };
    });
}

/** Fetch a recording's audio (streamed) by file name, from the recordings folder. */
export async function downloadRecording(name: string, path = recordingsPath()): Promise<Response> {
  const token = await getToken();
  const url = `${BASE}/DownloadFile?${new URLSearchParams({ token, path: `ivr2:/${path}/${name}` })}`;
  return fetch(url, { signal: AbortSignal.timeout(60_000) });
}

export interface YemotExtensionInfo {
  name: string;
  kind: string; // DIR / FILE …
  type: string | null; // ext.ini "type=" (e.g. record, menu, routing…)
  title: string | null;
  folderMove: string | null;
}

/** Read-only overview of the line: every top-level folder (extension) with its ext.ini type/title. */
export async function listExtensions(): Promise<YemotExtensionInfo[]> {
  const res = await call("GetIVR2Dir", { path: "ivr2:/" });
  if (res.responseStatus !== "OK") throw new Error(res.message ?? "שליפת השלוחות מימות נכשלה");
  const dirs = ((res.dirs as Record<string, unknown>[] | undefined) ?? []).map((d) => ({ name: String(d.name ?? d), kind: "DIR" }));
  const files = ((res.files as Record<string, unknown>[] | undefined) ?? []).map((f) => ({ name: String(f.name), kind: String(f.fileType ?? "FILE") }));
  const token = await getToken();
  const pick = (ini: string, key: string) => ini.match(new RegExp(`^\\s*${key}\\s*=\\s*(.*)$`, "mi"))?.[1]?.trim() || null;
  const out: YemotExtensionInfo[] = [];
  for (const d of dirs.slice(0, 60)) {
    let ini = "";
    try {
      const r = await fetch(`${BASE}/DownloadFile?${new URLSearchParams({ token, path: `ivr2:/${d.name}/ext.ini` })}`, {
        signal: AbortSignal.timeout(10_000),
      });
      if (r.ok) ini = await r.text();
    } catch {
      /* ignore */
    }
    out.push({ name: d.name, kind: d.kind, type: pick(ini, "type"), title: pick(ini, "title") ?? pick(ini, "name"), folderMove: pick(ini, "folder_move") });
  }
  void files;
  return out;
}
