"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import { AnimatePresence, motion } from "motion/react";
import { CornerDownLeft, Loader2, Search } from "lucide-react";
import { cn } from "@/lib/cn";
import { apiFetch } from "@/lib/client";

type Hit = { group: string; title: string; subtitle: string; href: string };

export function CommandSearch({ open, onClose }: { open: boolean; onClose: () => void }) {
  const router = useRouter();
  const [q, setQ] = React.useState("");
  const [hits, setHits] = React.useState<Hit[]>([]);
  const [loading, setLoading] = React.useState(false);
  const [idx, setIdx] = React.useState(0);
  React.useEffect(() => { if (!open) { setQ(""); setHits([]); } }, [open]);
  React.useEffect(() => {
    if (q.trim().length < 2) { setHits([]); return; }
    setLoading(true);
    const h = setTimeout(() => apiFetch<Hit[]>(`/api/search?q=${encodeURIComponent(q)}`).then((r) => { setHits(r); setIdx(0); }).catch(() => setHits([])).finally(() => setLoading(false)), 180);
    return () => clearTimeout(h);
  }, [q]);
  const go = (h: Hit) => { onClose(); router.push(h.href); };
  const groups = [...new Set(hits.map((h) => h.group))];
  return (
    <AnimatePresence>
      {open && (
        <div className="fixed inset-0 z-[55] flex items-start justify-center p-4 pt-[12vh]">
          <motion.div className="absolute inset-0 bg-ink/25 backdrop-blur-[2px]" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} onClick={onClose} />
          <motion.div initial={{ opacity: 0, scale: 0.98, y: -6 }} animate={{ opacity: 1, scale: 1, y: 0 }} exit={{ opacity: 0, scale: 0.98 }} transition={{ duration: 0.16 }} className="relative w-full max-w-xl overflow-hidden rounded-2xl border border-line bg-surface shadow-[var(--shadow-pop)]">
            <div className="flex items-center gap-2.5 border-b border-line px-4">
              {loading ? <Loader2 className="size-4 animate-spin text-muted" /> : <Search className="size-4 text-muted" />}
              <input
                autoFocus
                value={q}
                onChange={(e) => setQ(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Escape") onClose();
                  if (e.key === "ArrowDown") { e.preventDefault(); setIdx((i) => Math.min(i + 1, hits.length - 1)); }
                  if (e.key === "ArrowUp") { e.preventDefault(); setIdx((i) => Math.max(i - 1, 0)); }
                  if (e.key === "Enter" && hits[idx]) go(hits[idx]);
                }}
                placeholder="Invoice number, customer, vendor, UTR, GSTIN or amount"
                className="h-12 flex-1 bg-transparent text-[14px] outline-none placeholder:text-faint"
              />
            </div>
            <div className="max-h-[52vh] overflow-y-auto p-1.5">
              {q.trim().length >= 2 && !loading && hits.length === 0 && <div className="px-3 py-8 text-center text-[13px] text-muted">No matches for “{q}”.</div>}
              {q.trim().length < 2 && <div className="px-3 py-6 text-center text-[12.5px] text-muted">Type at least two characters. Amounts work too, e.g. 11000.</div>}
              {groups.map((g) => (
                <div key={g} className="mb-1">
                  <div className="px-3 pt-2 pb-1 text-[11px] font-medium tracking-wide text-faint uppercase">{g}</div>
                  {hits.filter((h) => h.group === g).map((h) => {
                    const i = hits.indexOf(h);
                    return (
                      <button key={i} onMouseEnter={() => setIdx(i)} onClick={() => go(h)} className={cn("flex w-full items-center gap-3 rounded-lg px-3 py-2 text-left", i === idx && "bg-brand-50")}>
                        <span className="min-w-0 flex-1">
                          <span className="block truncate text-[13.5px] font-medium">{h.title}</span>
                          <span className="block truncate text-[12px] text-muted">{h.subtitle}</span>
                        </span>
                        {i === idx && <CornerDownLeft className="size-3.5 text-muted" />}
                      </button>
                    );
                  })}
                </div>
              ))}
            </div>
          </motion.div>
        </div>
      )}
    </AnimatePresence>
  );
}
