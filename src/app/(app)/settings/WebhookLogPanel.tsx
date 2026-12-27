"use client";

import { useState } from "react";
import { api } from "@/lib/client";

interface Row {
  id: number;
  entityType: string | null;
  status: string;
  error: string | null;
  createdAt: string;
  payload: string;
}

export function WebhookLogPanel() {
  const [rows, setRows] = useState<Row[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [open, setOpen] = useState<number | null>(null);

  async function load() {
    setBusy(true);
    setErr(null);
    try {
      setRows(await api<Row[]>("/api/webhooks/log"));
    } catch (e) {
      setErr(e instanceof Error ? e.message : "שגיאה");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div>
      <p className="mb-3 text-sm text-gray-500">
        ההודעות האחרונות ש"קשר" שלחה לאתר, כפי שהגיעו (מזהה כרטיס מוסתר). לבדיקה אילו שדות מגיעים.
      </p>
      <button className="btn-secondary" onClick={load} disabled={busy}>
        {busy ? "טוען…" : rows ? "רענן" : "הצג הודעות אחרונות"}
      </button>
      {err && <p className="mt-2 text-sm text-red-600">{err}</p>}
      {rows && (
        <div className="mt-3 space-y-2">
          {rows.length === 0 && <p className="text-sm text-gray-400">אין הודעות שמורות</p>}
          {rows.map((r) => (
            <div key={r.id} className="rounded-lg border border-gray-200">
              <button
                type="button"
                className="flex w-full items-center justify-between px-3 py-2 text-right text-sm hover:bg-gray-50"
                onClick={() => setOpen(open === r.id ? null : r.id)}
              >
                <span>
                  {new Date(r.createdAt).toLocaleString("he-IL")} · {r.entityType ?? "?"} · {r.status}
                  {r.error ? ` · ${r.error}` : ""}
                </span>
                <span className="text-gray-400">{open === r.id ? "▾" : "▸"}</span>
              </button>
              {open === r.id && (
                <pre dir="ltr" className="max-h-72 overflow-auto whitespace-pre-wrap break-all border-t border-gray-100 bg-gray-50 p-3 text-xs">
                  {r.payload}
                </pre>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
