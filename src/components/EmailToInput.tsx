"use client";

import { useEffect, useRef, useState } from "react";
import { api } from "@/lib/client";

type C = { id: number; titleBefore?: string | null; firstName: string; lastName: string | null; titleAfter?: string | null; email: string | null; phone: string | null };

let cache: C[] | null = null;
let loading: Promise<C[]> | null = null;
async function loadContacts(): Promise<C[]> {
  if (cache) return cache;
  loading ??= api<C[]>("/api/contacts").then((r) => (cache = r.filter((c) => c.email)));
  return loading;
}
const nameOf = (c: C) => [c.titleBefore, c.firstName, c.lastName, c.titleAfter].filter(Boolean).join(" ");

/** Recipient field: type an address, or type a donor's name and pick him — his e-mail fills in. */
export function EmailToInput({
  value,
  onChange,
  placeholder = "כתובת מייל או שם תורם",
  className = "input",
  required,
}: {
  value: string;
  onChange: (v: string) => void;
  placeholder?: string;
  className?: string;
  required?: boolean;
}) {
  const [contacts, setContacts] = useState<C[]>(cache ?? []);
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    loadContacts().then(setContacts).catch(() => {});
  }, []);
  useEffect(() => {
    const close = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", close);
    return () => document.removeEventListener("mousedown", close);
  }, []);

  const q = value.trim();
  const words = q.split(/\s+/).filter(Boolean);
  const hits =
    q && !q.includes("@")
      ? contacts
          .filter((c) => {
            const hay = `${nameOf(c)} ${c.phone ?? ""} ${c.email ?? ""}`;
            return words.every((w) => hay.includes(w));
          })
          .slice(0, 8)
      : [];

  return (
    <div className="relative" ref={ref}>
      <input
        type="text"
        inputMode="email"
        autoComplete="off"
        className={className}
        value={value}
        onChange={(e) => {
          onChange(e.target.value);
          setOpen(true);
        }}
        onFocus={() => setOpen(true)}
        placeholder={placeholder}
        required={required}
      />
      {open && hits.length > 0 && (
        <div className="absolute z-30 mt-1 max-h-60 w-full overflow-y-auto rounded-lg border border-gray-200 bg-white shadow-xl">
          {hits.map((c) => (
            <button
              key={c.id}
              type="button"
              className="block w-full px-3 py-2 text-right text-sm hover:bg-gray-50"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => {
                onChange(c.email!);
                setOpen(false);
              }}
            >
              <span className="font-medium">{nameOf(c)}</span>
              <span className="mr-2 text-xs text-gray-500" dir="ltr">
                {c.email}
              </span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
