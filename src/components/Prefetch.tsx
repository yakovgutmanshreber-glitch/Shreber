"use client";

import { useEffect } from "react";
import { api, peek } from "@/lib/client";

// After the app is up, quietly load the main lists once so switching tabs shows data instantly
// (they land in the same in-memory cache the pages already seed from).
const PATHS = [
  "/api/contacts",
  "/api/special-donations",
  "/api/obligations?standalone=true&kind=income",
  "/api/transactions?loose=true&kind=income",
  "/api/obligations?standalone=true&kind=expense",
  "/api/transactions?loose=true&kind=expense",
  "/api/list-options",
];

export function Prefetch() {
  useEffect(() => {
    let cancelled = false;
    const t = setTimeout(async () => {
      for (const p of PATHS) {
        if (cancelled) return;
        if (peek(p) !== undefined) continue;
        try {
          await api(p);
        } catch {
          /* a failed warm-up is harmless */
        }
      }
    }, 2500);
    return () => {
      cancelled = true;
      clearTimeout(t);
    };
  }, []);
  return null;
}
