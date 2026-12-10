import { eq } from "drizzle-orm";
import * as t from "@/db/schema";
import { requireSession } from "@/server/auth";
import { can, ROLE_LABEL } from "@/server/core";
import { listMembers, listPeriods } from "@/server/admin";
import { PageHeader, Tabs } from "@/components/ui";
import { AppSettingsForm, MembersPanel, PeriodsPanel, ProfileForm } from "@/components/settings/settings-view";
import { one, type SP } from "@/lib/page";

export const metadata = { title: "Settings" };

export default async function SettingsPage({ searchParams }: { searchParams: SP }) {
  const s = await requireSession();
  const tab = one((await searchParams).tab) ?? "profile";
  const [[profile], [settings], members, periods] = await Promise.all([
    s.db.select().from(t.businessProfiles).where(eq(t.businessProfiles.orgId, s.orgId)),
    s.db.select().from(t.applicationSettings).where(eq(t.applicationSettings.orgId, s.orgId)),
    listMembers(s),
    listPeriods(s),
  ]);
  const manage = can(s.role, "settings.manage");
  return (
    <div className="space-y-5">
      <PageHeader title="Settings" description="Business profile, preferences, team and period locking" />
      <Tabs active={tab} tabs={[{ id: "profile", label: "Business profile", href: "/settings" }, { id: "app", label: "Preferences", href: "/settings?tab=app" }, { id: "team", label: "Team & roles", href: "/settings?tab=team" }, { id: "periods", label: "Periods", href: "/settings?tab=periods" }]} />
      {tab === "profile" && <ProfileForm profile={JSON.parse(JSON.stringify(profile))} canEdit={manage} />}
      {tab === "app" && <AppSettingsForm settings={JSON.parse(JSON.stringify(settings))} canEdit={manage} />}
      {tab === "team" && <MembersPanel members={JSON.parse(JSON.stringify(members))} me={s.userId ?? ""} canManage={can(s.role, "members.manage")} roles={ROLE_LABEL} />}
      {tab === "periods" && <PeriodsPanel periods={JSON.parse(JSON.stringify(periods))} canLock={can(s.role, "period.lock")} />}
    </div>
  );
}
