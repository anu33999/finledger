"use client";

import * as React from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { X } from "lucide-react";

export interface FilterDef {
  key: string;
  label: string;
  options?: { value: string; label: string }[];
  kind?: "select" | "date";
}

/** URL-driven filter bar: every filter lives in the query string so filtered views are shareable and survive reloads. */
export function FilterBar({ filters, keep = [] }: { filters: FilterDef[]; keep?: string[] }) {
  const router = useRouter();
  const path = usePathname();
  const sp = useSearchParams();
  const set = (k: string, v: string) => {
    const p = new URLSearchParams(sp.toString());
    if (v) p.set(k, v); else p.delete(k);
    p.delete("page");
    router.push(`${path}?${p.toString()}`);
  };
  const active = filters.some((f) => sp.get(f.key));
  return (
    <div className="flex flex-wrap items-center justify-end gap-1.5">
      {filters.map((f) =>
        f.kind === "date" ? (
          <label key={f.key} className="flex h-9 items-center gap-1 rounded-full bg-surface px-3 text-[12.5px] text-muted shadow-[var(--shadow-card)] transition-shadow hover:shadow-[0_4px_12px_-6px_rgb(29_29_27/0.2)]">
            {f.label}
            <input type="date" value={sp.get(f.key) ?? ""} onChange={(e) => set(f.key, e.target.value)} className="w-[104px] bg-transparent text-[12.5px] text-ink-2 outline-none" />
          </label>
        ) : (
          <select key={f.key} value={sp.get(f.key) ?? ""} onChange={(e) => set(f.key, e.target.value)} className="h-9 max-w-[136px] truncate rounded-full border-0 bg-surface px-3 text-[12.5px] font-medium text-ink shadow-[var(--shadow-card)] transition-shadow hover:shadow-[0_4px_12px_-6px_rgb(29_29_27/0.2)]" aria-label={f.label}>
            <option value="">{f.label}: All</option>
            {f.options?.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
          </select>
        ),
      )}
      {active && (
        <button
          onClick={() => {
            const p = new URLSearchParams();
            for (const k of keep) { const v = sp.get(k); if (v) p.set(k, v); }
            router.push(`${path}?${p.toString()}`);
          }}
          className="inline-flex h-8 items-center gap-1 rounded-xl px-2 text-[12.5px] text-muted hover:bg-line-soft"
        >
          <X className="size-3.5" /> Clear
        </button>
      )}
    </div>
  );
}
