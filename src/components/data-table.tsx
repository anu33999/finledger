"use client";

import * as React from "react";
import { columnVisibilityFeature, tableFeatures, useTable } from "@tanstack/react-table";
import { ArrowDown, ArrowUp, ChevronLeft, ChevronRight, Columns3, Download, Search } from "lucide-react";
import { motion, useReducedMotion } from "motion/react";
import { cn } from "@/lib/cn";
import { Button, Checkbox, Input, Skeleton } from "./ui";

export interface Col<T> {
  id: string;
  header: string;
  cell: (row: T) => React.ReactNode;
  sortKey?: string;
  align?: "left" | "right";
  className?: string;
  hideable?: boolean;
  defaultHidden?: boolean;
}

const features = tableFeatures({ columnVisibilityFeature });

export interface DataTableProps<T> {
  columns: Col<T>[];
  rows: T[];
  rowId: (r: T) => string;
  onRowClick?: (r: T) => void;
  loading?: boolean;
  error?: string | null;
  empty?: React.ReactNode;
  search?: { value: string; onChange: (v: string) => void; placeholder?: string };
  filters?: React.ReactNode;
  sort?: { key: string; dir: "asc" | "desc"; onChange: (key: string, dir: "asc" | "desc") => void };
  pagination?: { page: number; pageSize: number; total: number; onPage: (p: number) => void };
  selectable?: boolean;
  bulkActions?: (selected: T[], clear: () => void) => React.ReactNode;
  exportHref?: (format: "csv" | "xlsx" | "pdf") => string;
  rowClassName?: (r: T) => string | undefined;
  /** CSS height cap for the scrolling body, or "fill" to stretch it to the bottom of the window. */
  maxHeight?: string;
}

export function DataTable<T extends object>(p: DataTableProps<T>) {
  const reduce = useReducedMotion();
  const [visibility, setVisibility] = React.useState<Record<string, boolean>>(() => Object.fromEntries(p.columns.filter((c) => c.defaultHidden).map((c) => [c.id, false])));
  const [selection, setSelection] = React.useState<Record<string, boolean>>({});
  const [colMenu, setColMenu] = React.useState(false);
  const [exportMenu, setExportMenu] = React.useState(false);

  const columns = React.useMemo(
    () =>
      p.columns.map((c) => ({
        id: c.id,
        header: c.header,
        accessorFn: (r: T) => r,
        cell: (info: { row: { original: T } }) => c.cell(info.row.original),
        enableHiding: c.hideable !== false,
      })),
    [p.columns],
  );
  const table = useTable({
    features,
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    columns: columns as any,
    data: p.rows,
    getRowId: (r) => p.rowId(r as T),
    state: { columnVisibility: visibility },
    onColumnVisibilityChange: setVisibility,
  });
  React.useEffect(() => setSelection({}), [p.rows]);
  // "fill": the body grows to the bottom of the window (leaving room for the pagination bar), so tall screens show no empty band.
  const scrollRef = React.useRef<HTMLDivElement>(null);
  const [fillHeight, setFillHeight] = React.useState<string | undefined>(undefined);
  React.useLayoutEffect(() => {
    if (p.maxHeight !== "fill") return;
    const measure = () => {
      const el = scrollRef.current;
      if (!el) return;
      const top = el.getBoundingClientRect().top + window.scrollY;
      const footer = p.pagination && p.pagination.total > 0 ? 72 : 0;
      setFillHeight(`${Math.max(320, window.innerHeight - top - footer - 24)}px`);
    };
    measure();
    window.addEventListener("resize", measure);
    const ro = new ResizeObserver(measure);
    if (scrollRef.current?.parentElement) ro.observe(scrollRef.current.parentElement);
    return () => { window.removeEventListener("resize", measure); ro.disconnect(); };
  }, [p.maxHeight, p.pagination]);

  const selected = p.rows.filter((r) => selection[p.rowId(r)]);
  const visibleCols = p.columns.filter((c) => visibility[c.id] !== false);
  const allSelected = p.rows.length > 0 && selected.length === p.rows.length;
  const pages = p.pagination ? Math.max(1, Math.ceil(p.pagination.total / p.pagination.pageSize)) : 1;

  return (
    <div className="flex flex-col">
      {(p.search || p.filters || p.exportHref) && (
        <div className="flex flex-wrap items-center gap-2 border-b border-line-soft px-6 py-4">
          {p.search && (
            <div className="relative w-full max-w-[280px]">
              <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-faint" />
              <Input value={p.search.value} onChange={(e) => p.search!.onChange(e.target.value)} placeholder={p.search.placeholder ?? "Search"} className="h-9 bg-canvas pl-8 text-[13px] border-transparent focus:bg-surface" />
            </div>
          )}
          {p.filters}
          <div className="ml-auto flex items-center gap-1.5">
            <div className="relative">
              <Button size="sm" variant="ghost" onClick={() => setColMenu((v) => !v)} aria-label="Columns"><Columns3 className="size-3.5" /> Columns</Button>
              {colMenu && (
                <div className="absolute right-0 z-20 mt-1 w-52 rounded-2xl bg-surface p-2 shadow-[var(--shadow-pop)]" onMouseLeave={() => setColMenu(false)}>
                  {p.columns.filter((c) => c.hideable !== false).map((c) => (
                    <div key={c.id} className="rounded-md px-2 py-1.5 hover:bg-canvas">
                      <Checkbox checked={visibility[c.id] !== false} onChange={(v) => setVisibility((s) => ({ ...s, [c.id]: v }))} label={c.header} />
                    </div>
                  ))}
                </div>
              )}
            </div>
            {p.exportHref && (
              <div className="relative">
                <Button size="sm" variant="ghost" onClick={() => setExportMenu((v) => !v)}><Download className="size-3.5" /> Export</Button>
                {exportMenu && (
                  <div className="absolute right-0 z-20 mt-1 w-36 rounded-2xl bg-surface p-1 shadow-[var(--shadow-pop)]" onMouseLeave={() => setExportMenu(false)}>
                    {(["csv", "xlsx", "pdf"] as const).map((f) => (
                      <a key={f} href={p.exportHref!(f)} className="block rounded-md px-3 py-1.5 text-[13px] hover:bg-canvas" onClick={() => setExportMenu(false)}>
                        {f === "xlsx" ? "Excel (.xlsx)" : f.toUpperCase()}
                      </a>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      )}
      {p.selectable && selected.length > 0 && p.bulkActions && (
        <div className="flex items-center gap-3 border-b border-line bg-brand-50/60 px-4 py-2 text-[13px]">
          <span className="font-medium text-brand">{selected.length} selected</span>
          {p.bulkActions(selected, () => setSelection({}))}
        </div>
      )}
      <div ref={scrollRef} className="overflow-auto" style={{ maxHeight: p.maxHeight === "fill" ? fillHeight : p.maxHeight }}>
        <table className="w-full border-collapse text-[13.5px]">
          <thead className="sticky top-0 z-10 bg-surface">
            <tr className="border-b border-line">
              {p.selectable && (
                <th className="w-9 py-2.5 pl-4">
                  <Checkbox checked={allSelected} onChange={(v) => setSelection(v ? Object.fromEntries(p.rows.map((r) => [p.rowId(r), true])) : {})} />
                </th>
              )}
              {visibleCols.map((c) => {
                const sorted = p.sort && c.sortKey && p.sort.key === c.sortKey ? p.sort.dir : null;
                return (
                  <th key={c.id} className={cn("px-4 py-3 text-[12.5px] font-medium text-muted whitespace-nowrap first:pl-6 last:pr-6", c.align === "right" ? "text-right" : "text-left")}>
                    {c.sortKey && p.sort ? (
                      <button className={cn("inline-flex items-center gap-1 hover:text-ink", c.align === "right" && "flex-row-reverse")} onClick={() => p.sort!.onChange(c.sortKey!, sorted === "desc" ? "asc" : "desc")}>
                        {c.header}
                        {sorted === "asc" ? <ArrowUp className="size-3" /> : sorted === "desc" ? <ArrowDown className="size-3" /> : <ArrowDown className="size-3 opacity-0 group-hover:opacity-40" />}
                      </button>
                    ) : (
                      c.header
                    )}
                  </th>
                );
              })}
            </tr>
          </thead>
          <tbody>
            {p.loading &&
              Array.from({ length: 6 }).map((_, i) => (
                <tr key={i} className="border-b border-line-soft">
                  {p.selectable && <td className="py-3 pl-4" />}
                  {visibleCols.map((c) => (
                    <td key={c.id} className="px-4 py-3"><Skeleton className="h-3.5 w-full max-w-[140px]" /></td>
                  ))}
                </tr>
              ))}
            {!p.loading && p.error && (
              <tr><td colSpan={visibleCols.length + 1} className="px-4 py-10 text-center text-[13px] text-danger">{p.error}</td></tr>
            )}
            {!p.loading && !p.error && p.rows.length === 0 && (
              <tr><td colSpan={visibleCols.length + 1}>{p.empty ?? <div className="py-12 text-center text-muted">No records</div>}</td></tr>
            )}
            {!p.loading &&
              !p.error &&
              table.getRowModel().rows.map((row, i) => {
                const r = row.original as T;
                const id = p.rowId(r);
                return (
                  <motion.tr
                    key={id}
                    layout={reduce ? false : "position"}
                    initial={reduce ? false : { opacity: 0, y: 8 }}
                    animate={{ opacity: 1, y: 0 }}
                    transition={{ layout: { type: "spring", stiffness: 380, damping: 36 }, delay: Math.min(i, 14) * 0.025, duration: 0.4, ease: [0.16, 1, 0.3, 1] }}
                    onClick={p.onRowClick ? () => p.onRowClick!(r) : undefined}
                    className={cn("border-b border-line-soft transition-colors last:border-0", p.onRowClick && "cursor-pointer hover:bg-canvas/80", selection[id] && "bg-brand-50/40", p.rowClassName?.(r))}
                  >
                    {p.selectable && (
                      <td className="py-3 pl-5" onClick={(e) => e.stopPropagation()}>
                        <Checkbox checked={!!selection[id]} onChange={(v) => setSelection((s) => ({ ...s, [id]: v }))} />
                      </td>
                    )}
                    {visibleCols.map((c) => (
                      <td key={c.id} className={cn("px-4 py-3 align-middle first:pl-6 last:pr-6", c.align === "right" && "text-right tnum", c.className)}>{c.cell(r)}</td>
                    ))}
                  </motion.tr>
                );
              })}
          </tbody>
        </table>
      </div>
      {p.pagination && p.pagination.total > 0 && (
        <div className="flex items-center justify-between border-t border-line-soft px-6 py-3 text-[12.5px] text-muted">
          <span className="tnum">
            {(p.pagination.page - 1) * p.pagination.pageSize + 1}–{Math.min(p.pagination.total, p.pagination.page * p.pagination.pageSize)} of {p.pagination.total}
          </span>
          <div className="flex items-center gap-1">
            <Button size="sm" variant="ghost" disabled={p.pagination.page <= 1} onClick={() => p.pagination!.onPage(p.pagination!.page - 1)} aria-label="Previous page"><ChevronLeft className="size-4" /></Button>
            <span className="tnum px-1">{p.pagination.page} / {pages}</span>
            <Button size="sm" variant="ghost" disabled={p.pagination.page >= pages} onClick={() => p.pagination!.onPage(p.pagination!.page + 1)} aria-label="Next page"><ChevronRight className="size-4" /></Button>
          </div>
        </div>
      )}
    </div>
  );
}
