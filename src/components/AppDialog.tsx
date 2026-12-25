"use client";

import { useEffect, useRef, useState } from "react";

type Req = {
  kind: "confirm" | "alert";
  message: string;
  confirmLabel?: string;
  danger?: boolean;
  resolve: (v: boolean) => void;
};

type Listener = (r: Req) => void;
let listener: Listener | null = null;
const queue: Req[] = [];

function push(r: Req) {
  if (listener) listener(r);
  else queue.push(r);
}

/** In-app replacement for window.confirm. Resolves true on approve, false on cancel. */
export function confirmDialog(
  message: string,
  opts?: { confirmLabel?: string; danger?: boolean },
): Promise<boolean> {
  if (typeof window === "undefined") return Promise.resolve(false);
  return new Promise((resolve) => push({ kind: "confirm", message, resolve, ...opts }));
}

/** In-app replacement for window.alert (fire and forget). */
export function uiAlert(message: string): void {
  if (typeof window === "undefined") return;
  push({ kind: "alert", message, resolve: () => {} });
}

/** Mount once in the app layout. */
export function AppDialogHost() {
  const [cur, setCur] = useState<Req | null>(null);
  const pending = useRef<Req[]>([]);

  useEffect(() => {
    const show = (r: Req) => {
      setCur((c) => {
        if (c) {
          pending.current.push(r);
          return c;
        }
        return r;
      });
    };
    listener = show;
    while (queue.length) show(queue.shift()!);
    return () => {
      listener = null;
    };
  }, []);

  function close(v: boolean) {
    cur?.resolve(v);
    setCur(pending.current.shift() ?? null);
  }

  useEffect(() => {
    if (!cur) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") close(false);
      if (e.key === "Enter") close(true);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  if (!cur) return null;
  const isConfirm = cur.kind === "confirm";
  return (
    <div
      className="fixed inset-0 z-[100] flex items-center justify-center bg-black/40 p-4"
      onClick={() => close(false)}
      role="dialog"
      aria-modal="true"
    >
      <div
        dir="rtl"
        className="w-full max-w-md rounded-2xl bg-white p-6 shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <p className="max-h-[60vh] overflow-y-auto whitespace-pre-line text-[15px] leading-relaxed text-gray-800">{cur.message}</p>
        <div className="mt-6 flex justify-start gap-3">
          <button
            autoFocus
            className={cur.danger ? "btn-danger" : "btn-primary"}
            onClick={() => close(true)}
          >
            {isConfirm ? (cur.confirmLabel ?? "אישור") : "אישור"}
          </button>
          {isConfirm && (
            <button className="btn-secondary" onClick={() => close(false)}>
              ביטול
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
