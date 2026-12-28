import React, { useEffect, useRef, useState } from "react";
import { Check, Copy } from "lucide-react";

interface Props {
  /** Exactly what lands on the clipboard. */
  value: string;
  label: string;
  className?: string;
}

/** Copies `value`, then says so on the button itself for two seconds. */
const CopyButton: React.FC<Props> = ({ value, label, className = "" }) => {
  const [state, setState] = useState<"idle" | "copied" | "failed">("idle");
  const timer = useRef<number | null>(null);
  useEffect(
    () => () => {
      if (timer.current !== null) window.clearTimeout(timer.current);
    },
    [],
  );

  const copy = async () => {
    let next: "copied" | "failed" = "copied";
    try {
      await navigator.clipboard.writeText(value);
    } catch {
      // Some in-app browsers block the clipboard; never claim it worked.
      next = "failed";
    }
    setState(next);
    if (timer.current !== null) window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setState("idle"), 2000);
  };

  return (
    <button
      type="button"
      onClick={copy}
      className={`inline-flex min-h-11 items-center justify-center gap-2 rounded-xl border border-brand-divider bg-white px-4 font-poppins text-sm font-medium text-brand-text transition-[background-color,transform] hover:bg-brand-secondary active:scale-[0.96] ${className}`}
    >
      {state === "copied" ? (
        <Check size={16} strokeWidth={3} className="text-green-700" aria-hidden="true" />
      ) : (
        <Copy size={16} aria-hidden="true" />
      )}
      <span aria-live="polite">
        {state === "copied" ? "Copied" : state === "failed" ? "Couldn't copy" : label}
      </span>
    </button>
  );
};

export default CopyButton;
