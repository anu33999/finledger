"use client";

import * as React from "react";
import Link from "next/link";
import { Card } from "../ui";
import { DataTable, type Col } from "../data-table";

type Row = { id: string; action: string; entityType: string; entityId: string | null; before: unknown; after: unknown; reason: string | null; createdAt: string; user: string | null };

const link = (r: Row) => (r.entityType === "invoice" && r.entityId ? `/invoices/${r.entityId}` : r.entityType === "bank_transaction" && r.entityId ? `/bank?tab=transactions&txn=${r.entityId}` : r.entityType === "tax_rate" ? "/gst?tab=rates" : null);

export function AuditView({ rows }: { rows: Row[] }) {
  const [q, setQ] = React.useState("");
  const [openId, setOpenId] = React.useState<string | null>(null);
  const shown = rows.filter((r) => !q || [r.action, r.entityType, r.user, r.reason].some((x) => x?.toLowerCase().includes(q.toLowerCase())));
  const cols: Col<Row>[] = [
    { id: "when", header: "When", cell: (r) => <span className="whitespace-nowrap text-muted">{new Date(r.createdAt).toLocaleString("en-IN", { dateStyle: "medium", timeStyle: "medium" })}</span> },
    { id: "user", header: "User", cell: (r) => r.user ?? "System" },
    { id: "action", header: "Action", cell: (r) => <span className="font-mono text-[12px]">{r.action}</span> },
    { id: "entity", header: "Record", cell: (r) => { const l = link(r); return l ? <Link href={l} className="text-brand hover:underline" onClick={(e) => e.stopPropagation()}>{r.entityType.replace("_", " ")}</Link> : <span className="text-muted">{r.entityType.replace("_", " ")}</span>; } },
    { id: "reason", header: "Reason", cell: (r) => <span className="text-ink-2">{r.reason ?? "—"}</span> },
    { id: "detail", header: "", align: "right", cell: (r) => (r.before || r.after ? <span className="text-[12px] text-brand">{openId === r.id ? "Hide" : "Details"}</span> : null) },
  ];
  const open = rows.find((r) => r.id === openId);
  return (
    <>
      <Card>
        <DataTable columns={cols} rows={shown} rowId={(r) => r.id} search={{ value: q, onChange: setQ, placeholder: "Search action, user, reason" }} onRowClick={(r) => setOpenId((x) => (x === r.id ? null : r.id))} maxHeight="70vh" empty={<span>No audit entries.</span>} />
      </Card>
      {open && (
        <Card className="mt-4 grid gap-4 p-5 md:grid-cols-2">
          <div><div className="mb-1 text-[12px] font-medium text-muted">Before</div><pre className="max-h-80 overflow-auto rounded-xl bg-canvas p-3 text-[11.5px]">{JSON.stringify(open.before, null, 2) ?? "—"}</pre></div>
          <div><div className="mb-1 text-[12px] font-medium text-muted">After</div><pre className="max-h-80 overflow-auto rounded-xl bg-canvas p-3 text-[11.5px]">{JSON.stringify(open.after, null, 2) ?? "—"}</pre></div>
        </Card>
      )}
    </>
  );
}
