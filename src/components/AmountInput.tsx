"use client";

import { useEffect, useState } from "react";

type Props = Omit<React.InputHTMLAttributes<HTMLInputElement>, "value" | "onChange" | "type"> & {
  value: number | null | undefined;
  onChange: (n: number) => void;
};

// Numeric amount field that starts EMPTY (placeholder "סכום") instead of showing a
// real "0" you have to delete first. Keeps its own text while typing, so "0." and
// "0.5" can be typed; the numeric value (0 when empty) is passed up on every change.
export function AmountInput({ value, onChange, className, ...rest }: Props) {
  const [text, setText] = useState(Number(value) ? String(Number(value)) : "");
  useEffect(() => {
    // Sync when the value is changed from outside (e.g. a "fill balance" button).
    if (Number(text || 0) !== Number(value || 0)) setText(Number(value) ? String(Number(value)) : "");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value]);
  return (
    <input
      {...rest}
      type="number"
      step={rest.step ?? "0.01"}
      placeholder={rest.placeholder ?? "סכום"}
      className={className}
      value={text}
      onChange={(e) => {
        setText(e.target.value);
        onChange(Number(e.target.value || 0));
      }}
    />
  );
}
