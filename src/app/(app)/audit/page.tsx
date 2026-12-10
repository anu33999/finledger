import { requireSession } from "@/server/auth";
import { listAudit } from "@/server/admin";
import { PageHeader } from "@/components/ui";
import { AuditView } from "@/components/settings/audit-view";

export const metadata = { title: "Audit log" };

export default async function AuditPage() {
  const s = await requireSession();
  const rows = await listAudit(s, { limit: 500 });
  return (
    <div className="space-y-5">
      <PageHeader title="Audit log" description="Who changed what and when. Entries cannot be edited or deleted from the app." />
      <AuditView rows={JSON.parse(JSON.stringify(rows))} />
    </div>
  );
}
