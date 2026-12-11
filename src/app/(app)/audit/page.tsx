import { requireSession } from "@/server/auth";
import { listAudit } from "@/server/admin";
import { AuditView } from "@/components/settings/audit-view";

export const metadata = { title: "Audit log" };

export default async function AuditPage() {
  const s = await requireSession();
  const rows = await listAudit(s, { limit: 500 });
  return (
    <div className="space-y-5">
      <AuditView rows={JSON.parse(JSON.stringify(rows))} />
    </div>
  );
}
