import { requireSession } from "@/server/auth";
import { refreshDueNotifications } from "@/server/admin";
import { currentPeriod } from "@/server/period";
import { Shell } from "@/components/shell";
import { can, ROLE_LABEL } from "@/server/core";

export default async function AppLayout({ children }: LayoutProps<"/">) {
  const s = await requireSession();
  await refreshDueNotifications(s).catch(() => {});
  const { fy } = await currentPeriod();
  return (
    <Shell
      user={{ name: s.user.name, email: s.user.email, role: ROLE_LABEL[s.role] }}
      org={{ name: s.org.name, isDemo: s.org.isDemo }}
      fyStart={fy.startYear}
      canWrite={can(s.role, "invoice.write")}
    >
      {children}
    </Shell>
  );
}
