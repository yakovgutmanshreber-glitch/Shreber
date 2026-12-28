"use client";

import { useEffect, useRef, useState } from "react";
import { api } from "@/lib/client";
import { uiAlert } from "@/components/AppDialog";

export type PendingFile = { name: string; type: string; data: string; preview?: string };
type Saved = { id: number; name: string; type: string; size: number };

const MAX = 3 * 1024 * 1024;

// Reads a pasted/picked file as base64; big images are shrunk (JPEG, max 1600px) so they fit.
export async function readFile(f: File): Promise<PendingFile> {
  const asData = (blob: Blob) =>
    new Promise<string>((res, rej) => {
      const r = new FileReader();
      r.onload = () => res(String(r.result).split(",")[1] ?? "");
      r.onerror = () => rej(new Error("קריאת הקובץ נכשלה"));
      r.readAsDataURL(blob);
    });
  const name = f.name && f.name !== "image.png" ? f.name : `צילום מסך ${new Date().toLocaleTimeString("he-IL")}.png`;
  if (f.type.startsWith("image/") && f.size > 900 * 1024) {
    const bmp = await createImageBitmap(f);
    const k = Math.min(1, 1600 / Math.max(bmp.width, bmp.height));
    const c = document.createElement("canvas");
    c.width = Math.round(bmp.width * k);
    c.height = Math.round(bmp.height * k);
    c.getContext("2d")!.drawImage(bmp, 0, 0, c.width, c.height);
    const blob: Blob = await new Promise((res) => c.toBlob((b) => res(b!), "image/jpeg", 0.85));
    if (blob.size > MAX) throw new Error(`"${name}" גדול מדי (עד 3MB)`);
    return { name: name.replace(/\.\w+$/, "") + ".jpg", type: "image/jpeg", data: await asData(blob), preview: c.toDataURL("image/jpeg", 0.4) };
  }
  if (f.size > MAX) throw new Error(`"${name}" גדול מדי (עד 3MB)`);
  const data = await asData(f);
  return { name, type: f.type || "application/octet-stream", data, preview: f.type.startsWith("image/") ? `data:${f.type};base64,${data}` : undefined };
}

export async function uploadFiles(donationId: number, files: PendingFile[]) {
  for (const f of files) {
    await api("/api/special-donation-files", { method: "POST", body: { donationId, name: f.name, type: f.type, data: f.data } });
  }
}

export async function openSaved(id: number) {
  const r = await api<{ name: string; type: string; data: string }>(`/api/special-donation-files?id=${id}`);
  const bin = atob(r.data);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  window.open(URL.createObjectURL(new Blob([bytes], { type: r.type })), "_blank");
}

/** Attachments box: choose files, drag them in, or paste a screenshot (Ctrl+V / Win+V) anywhere in the form. */
export function DonationFiles({
  donationId,
  pending,
  setPending,
  active = true,
}: {
  donationId?: number;
  pending: PendingFile[];
  setPending: (f: PendingFile[]) => void;
  active?: boolean; // only the active box takes a pasted screenshot
}) {
  const [saved, setSaved] = useState<Saved[]>([]);
  const input = useRef<HTMLInputElement>(null);

  const load = () => {
    if (donationId) api<Saved[]>(`/api/special-donation-files?donationId=${donationId}`).then(setSaved).catch(() => {});
  };
  useEffect(load, [donationId]); // eslint-disable-line react-hooks/exhaustive-deps

  async function add(list: File[]) {
    try {
      const read = await Promise.all(list.map(readFile));
      if (donationId) {
        await uploadFiles(donationId, read);
        load();
      } else setPending([...pending, ...read]);
    } catch (e) {
      uiAlert(e instanceof Error ? e.message : "שגיאה"); // immediately, before saving
    }
  }

  // expose paste handling to the form through a window-level listener while this box is mounted
  useEffect(() => {
    const h = (e: ClipboardEvent) => {
      if (!active) return;
      const files = Array.from(e.clipboardData?.files ?? []);
      if (files.length === 0) return;
      e.preventDefault();
      void add(files);
    };
    window.addEventListener("paste", h);
    return () => window.removeEventListener("paste", h);
  }); // re-bound each render so it always sees the current list

  return (
    <div
      className="rounded-lg border border-dashed border-gray-300 p-3"
      onDragOver={(e) => e.preventDefault()}
      onDrop={(e) => {
        e.preventDefault();
        void add(Array.from(e.dataTransfer.files));
      }}
    >
      <div className="flex items-center justify-between">
        <span className="text-sm font-medium">📎 קבצים וצילומי מסך</span>
        <button type="button" className="btn-secondary text-xs" onClick={() => input.current?.click()}>
          בחר קבצים
        </button>
        <input ref={input} type="file" multiple hidden onChange={(e) => { void add(Array.from(e.target.files ?? [])); e.target.value = ""; }} />
      </div>
      <p className="mt-1 text-xs text-gray-400">אפשר להדביק צילום מסך עם Ctrl+V (או Win+V ובחירה), או לגרור קובץ לכאן. עד 3MB לקובץ.</p>
      <div className="mt-2 flex flex-wrap gap-2">
        {saved.map((f) => (
          <span key={f.id} className="flex items-center gap-2 rounded-md bg-gray-100 px-2 py-1 text-xs">
            <button type="button" className="text-brand-600 hover:underline" onClick={() => void openSaved(f.id)}>
              {f.name}
            </button>
            <button type="button" className="text-red-500" onClick={async () => { await api(`/api/special-donation-files?id=${f.id}`, { method: "DELETE" }); load(); }}>✕</button>
          </span>
        ))}
        {pending.map((f, i) => (
          <span key={i} className="flex items-center gap-2 rounded-md bg-amber-50 px-2 py-1 text-xs">
            {f.preview && /* eslint-disable-next-line @next/next/no-img-element */ <img src={f.preview} alt="" className="h-8 w-8 rounded object-cover" />}
            {f.name}
            <button type="button" className="text-red-500" onClick={() => setPending(pending.filter((_, j) => j !== i))}>✕</button>
          </span>
        ))}
      </div>
    </div>
  );
}
