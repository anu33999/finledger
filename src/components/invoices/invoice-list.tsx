"use client";

import * as React from "react";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { FileText, Upload } from "lucide-react";
import { formatINR } from "@/lib/money";
import { apiFetch, qs } from "@/lib/client";
import type { PaymentStatus } from "@/lib/status";
import { Badge, Button, ButtonLink, Card, EmptyState, InvoiceStatusCell, TypeBadge, useToast } from "../ui";
import { DataTable, type Col } from "../data-table";
import { FilterBar } from "../filter-bar";
import { fmtDate } from "../accounts/accounts-view";

export type InvRow = { id: string; type: "sales" | "purchase"; state: string; number: string | null; partyName: string; issueDate: string; dueDate: string; taxableTotal: string; taxTotal: string; grandTotal: string; settled: string; outstanding: string; payment: PaymentStatus; overdue: boolean; disputed: boolean; daysOverdue: number; source: string };

const STATUS_OPTS = [
  { value: "draft", label: "Draft" },
  { value: "pending", label: "Pending" },
  { value: "partially_paid", label: "Partially paid" },
  { value: "paid", label: "Paid" },
  { value: "overdue", label: "Overdue" },
  { value: "open", label: "Open (unpaid balance)" },
  { value: "disputed", label: "Disputed" },
  { value: "cancelled", label: "Cancelled" },
];

/** `only="purchase"` shows bills only (the Bills section); no type filter or type column then. */
export function InvoiceList({ parties, canWrite, only }: { parties: { id: string; name: string }[]; fy: { from: string; to: string }; canWrite: boolean; only?: "sales" | "purchase" }) {
  const bills = only === "purchase";
  const sp = useSearchParams();
  const router = useRouter();
  const path = usePathname();
  const toast = useToast();
  const [data, setData] = React.useState<{ rows: InvRow[]; total: number } | null>(null);
  const [err, setErr] = React.useState<string | null>(null);
  const [q, setQ] = React.useState(sp.get("q") ?? "");
  const [reload, setReload] = React.useState(0);
  const params = {
    type: only ?? sp.get("type") ?? undefined,
    status: sp.get("status") ?? undefined,
    party: sp.get("party") ?? undefined,
    from: sp.get("from") ?? undefined,
    to: sp.get("to") ?? undefined,
    sort: sp.get("sort") ?? "issueDate",
    dir: (sp.get("dir") as "asc" | "desc") ?? "desc",
    page: Number(sp.get("page") ?? 1),
  };
  const setParam = React.useCallback((o: Record<string, string | undefined>) => {
    const p = new URLSearchParams(sp.toString());
    for (const [k, v] of Object.entries(o)) v ? p.set(k, v) : p.delete(k);
    router.replace(`${path}?${p.toString()}`, { scroll: false });
  }, [sp, router, path]);

  React.useEffect(() => {
    const h = setTimeout(() => { if ((sp.get("q") ?? "") !== q) setParam({ q: q || undefined, page: undefined }); }, 250);
    return () => clearTimeout(h);
  }, [q, sp, setParam]);

  const key = sp.toString();
  React.useEffect(() => {
    setErr(null);
    apiFetch<{ rows: InvRow[]; total: number }>(`/api/invoices${qs({ ...params, q: sp.get("q"), pageSize: 25 })}`).then(setData).catch((e) => setErr(e.message));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, reload]);

  const cols: Col<InvRow>[] = [
    { id: "number", header: bills ? "Bill" : "Invoice", sortKey: "number", cell: (r) => <Link href={`/invoices/${r.id}`} className="font-medium text-ink hover:text-brand" onClick={(e) => e.stopPropagation()}>{r.number ?? <span className="text-faint italic">Draft</span>}</Link> },
    { id: "party", header: bills ? "Vendor" : "Customer / vendor", sortKey: "party", cell: (r) => r.partyName },
    ...(only ? [] : [{ id: "type", header: "Type", hideable: true, cell: (r: InvRow) => <TypeBadge type={r.type} /> }]),
    { id: "issue", header: bills ? "Bill date" : "Issued", sortKey: "issueDate", cell: (r) => <span className="whitespace-nowrap">{fmtDate(r.issueDate)}</span> },
    { id: "due", header: "Due", sortKey: "dueDate", hideable: true, cell: (r) => <span className="whitespace-nowrap">{fmtDate(r.dueDate)}</span> },
    { id: "taxable", header: "Taxable", align: "right", hideable: true, defaultHidden: true, cell: (r) => <span className="tnum">{formatINR(r.taxableTotal)}</span> },
    { id: "gst", header: "GST", align: "right", hideable: true, cell: (r) => <span className="tnum text-muted">{formatINR(r.taxTotal)}</span> },
    { id: "total", header: "Total", align: "right", sortKey: "total", cell: (r) => <span className="tnum font-medium">{formatINR(r.grandTotal)}</span> },
    { id: "outstanding", header: "Outstanding", align: "right", sortKey: "outstanding", cell: (r) => <span className={`tnum ${Number(r.outstanding) > 0 ? "text-ink" : "text-faint"}`}>{formatINR(r.outstanding)}</span> },
    { id: "status", header: "Status", cell: (r) => <InvoiceStatusCell payment={r.payment} overdue={r.overdue} disputed={r.disputed} daysOverdue={r.daysOverdue} /> },
    { id: "source", header: "Source", hideable: true, defaultHidden: true, cell: (r) => <span className="text-muted capitalize">{r.source}</span> },
  ];

  const filtered = !!((!only && params.type) || params.status || params.party || params.from || params.to || sp.get("q"));
  return (
    <Card>
      <DataTable
        columns={cols}
        rows={data?.rows ?? []}
        rowId={(r) => r.id}
        loading={!data && !err}
        error={err}
        onRowClick={(r) => router.push(`/invoices/${r.id}`)}
        rowClassName={(r) => (r.type === "sales" ? "shadow-[inset_4px_0_0_var(--color-sales)]" : "bg-purchase-bg/40 shadow-[inset_4px_0_0_var(--color-purchase)]")}
        search={{ value: q, onChange: setQ, placeholder: "Number, party, GSTIN or amount" }}
        filters={
          <FilterBar
            filters={[
              ...(only ? [] : [{ key: "type", label: "Type", options: [{ value: "sales", label: "Sales" }, { value: "purchase", label: "Purchase" }] }]),
              { key: "status", label: "Status", options: STATUS_OPTS },
              { key: "party", label: bills ? "Vendor" : "Party", options: parties.map((p) => ({ value: p.id, label: p.name })) },
              { key: "from", label: "From", kind: "date" },
              { key: "to", label: "To", kind: "date" },
            ]}
          />
        }
        sort={{ key: params.sort, dir: params.dir, onChange: (k, d) => setParam({ sort: k, dir: d, page: undefined }) }}
        pagination={{ page: params.page, pageSize: 25, total: data?.total ?? 0, onPage: (p) => setParam({ page: String(p) }) }}
        exportHref={(format) => `/api/export${qs({ report: "invoices", format, type: params.type, status: params.status, party: params.party, from: params.from, to: params.to, q: sp.get("q") })}`}
        selectable={canWrite}
        bulkActions={(sel, clear) => {
          const drafts = sel.filter((r) => r.state === "draft");
          return (
            <>
              <Button
                size="sm"
                variant="secondary"
                disabled={!drafts.length}
                onClick={async () => {
                  let ok = 0;
                  const errors: string[] = [];
                  for (const d of drafts) {
                    try { await apiFetch(`/api/invoices/${d.id}/actions`, { method: "POST", json: { action: "finalise" } }); ok++; } catch (e) { errors.push(`${d.partyName}: ${(e as Error).message}`); }
                  }
                  toast(errors.length ? { tone: "error", title: `${ok} finalised, ${errors.length} failed`, body: errors[0] } : { tone: "success", title: `${ok} invoice${ok === 1 ? "" : "s"} finalised` });
                  clear();
                  setReload((x) => x + 1);
                }}
              >
                Finalise {drafts.length || ""} draft{drafts.length === 1 ? "" : "s"}
              </Button>
              <Button size="sm" variant="ghost" onClick={() => sel.filter((r) => r.state !== "draft").forEach((r) => window.open(`/api/invoices/${r.id}/pdf`, "_blank"))}>Download PDFs</Button>
            </>
          );
        }}
        empty={
          filtered ? (
            <EmptyState icon={FileText} title="No invoices match these filters" body="Clear a filter or widen the date range." />
          ) : (
            <EmptyState
              icon={FileText}
              title="No invoices yet"
              body="Create your first invoice or upload existing ones. GST, receivables and the ledger update from them automatically."
              action={canWrite && <div className="flex gap-2"><ButtonLink href="/invoices?tab=create" variant="primary">Create invoice</ButtonLink><ButtonLink href="/invoices?tab=upload"><Upload className="size-4" /> Upload</ButtonLink></div>}
            />
          )
        }
      />
    </Card>
  );
}
