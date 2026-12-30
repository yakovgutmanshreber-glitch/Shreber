"use client";

import { useState } from "react";

/** Compact multi-category filter: a searchable dropdown to add categories, chips only for the chosen ones. */
export function CategoryFilter({
  all,
  present,
  selected,
  onChange,
}: {
  all: string[];
  present: Set<string>;
  selected: Set<string>;
  onChange: (next: Set<string>) => void;
}) {
  const [q, setQ] = useState("");
  const options = all.filter((c) => !selected.has(c) && (!q.trim() || c.includes(q.trim())));
  const add = (c: string) => {
    if (!c) return;
    onChange(new Set([...selected, c]));
    setQ("");
  };
  const remove = (c: string) => {
    const n = new Set(selected);
    n.delete(c);
    onChange(n);
  };
  return (
    <div className="card p-4">
      <div className="mb-2 text-xs font-semibold text-slate-400">סינון לפי קטגוריה (אפשר לבחור כמה · ללא בחירה = הכל)</div>
      <div className="flex flex-wrap items-center gap-2">
        <input
          className="input !w-40"
          placeholder="חפש קטגוריה…"
          value={q}
          onChange={(e) => setQ(e.target.value)}
        />
        <select className="input !w-auto min-w-[14rem]" value="" onChange={(e) => add(e.target.value)}>
          <option value="">{options.length ? `הוסף קטגוריה (${options.length})…` : "אין קטגוריות מתאימות"}</option>
          {options.map((c) => (
            <option key={c} value={c}>
              {c}
              {present.has(c) ? "" : " (0)"}
            </option>
          ))}
        </select>
        {selected.size > 0 && (
          <button type="button" className="text-sm font-medium text-rose-600 hover:underline" onClick={() => onChange(new Set())}>
            נקה הכל
          </button>
        )}
      </div>
      {selected.size > 0 && (
        <div className="mt-3 flex flex-wrap gap-2">
          {[...selected].map((c) => (
            <button
              key={c}
              type="button"
              onClick={() => remove(c)}
              className="rounded-lg border border-brand-500 bg-brand-50 px-3 py-1.5 text-sm font-medium text-brand-700"
              title="הסר"
            >
              {c} ✕
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
