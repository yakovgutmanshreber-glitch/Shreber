"use client";

import { useState } from "react";

export interface ReceiptNameValue {
  receiptName: string;
  receiptTz: string;
}

export const EMPTY_RECEIPT: ReceiptNameValue = { receiptName: "", receiptTz: "" };

/** Request fields for the charge endpoints — empty unless a receipt name was given. */
export const receiptBody = (v: ReceiptNameValue) =>
  v.receiptName.trim()
    ? { receiptName: v.receiptName.trim(), receiptTz: v.receiptTz.trim() || undefined }
    : {};

// "קבלה על שם אחר" — by default the receipt is issued to the donor (the contact).
// Tick the box to issue it in someone else's name (+ optional ת.ז.).
export function ReceiptNameFields({
  value,
  onChange,
}: {
  value: ReceiptNameValue;
  onChange: (v: ReceiptNameValue) => void;
}) {
  const [open, setOpen] = useState(Boolean(value.receiptName));
  return (
    <div className="rounded-lg border border-gray-200 bg-gray-50 p-3">
      <label className="flex items-center gap-2 text-sm font-medium text-gray-700">
        <input
          type="checkbox"
          checked={open}
          onChange={(e) => {
            setOpen(e.target.checked);
            if (!e.target.checked) onChange(EMPTY_RECEIPT);
          }}
        />
        קבלה על שם אחר
      </label>
      {open && (
        <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div>
            <label className="label">שם לקבלה</label>
            <input
              className="input"
              value={value.receiptName}
              onChange={(e) => onChange({ ...value, receiptName: e.target.value })}
              placeholder="שם פרטי ומשפחה"
            />
          </div>
          <div>
            <label className="label">ת.ז. / ח.פ. (אופציונלי)</label>
            <input
              className="input"
              inputMode="numeric"
              value={value.receiptTz}
              onChange={(e) => onChange({ ...value, receiptTz: e.target.value.replace(/\D/g, "").slice(0, 9) })}
            />
          </div>
        </div>
      )}
    </div>
  );
}
