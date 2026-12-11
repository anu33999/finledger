import * as t from "@/db/schema";
import { requireSession } from "@/server/auth";
import { can, ROLE_LABEL } from "@/server/core";
import { listMembers, listPeriods } from "@/server/admin";
import { Tabs } from "@/components/ui";
import { AppSettingsForm, BusinessSwitcher, MembersPanel, PeriodsPanel, ProfileForm } from "@/components/settings/settings-view";
import { one, type SP } from "@/lib/page";
import { listSellers } from "@/server/sellers";
import { eq } from "drizzle-orm";

export const metadata = { title: "Settings" };

export default async function SettingsPage({ searchParams }: { searchParams: SP }) {
  const s = await requireSession();
  const sp = await searchParams;
  const tab = one(sp.tab) ?? "profile";
  const biz = one(sp.biz) ?? "";
  const [sellers, [settings], members, periods] = await Promise.all([
    listSellers(s.db, s.orgId),
    s.db.select().from(t.applicationSettings).where(eq(t.applicationSettings.orgId, s.orgId)),
    listMembers(s),
    listPeriods(s),
  ]);
  const manage = can(s.role, "settings.manage");
  return (
    <div className="space-y-5">
      <Tabs active={tab} tabs={[{ id: "profile", label: "Business profile", href: "/settings" }, { id: "app", label: "Preferences", href: "/settings?tab=app" }, { id: "team", label: "Team & roles", href: "/settings?tab=team" }, { id: "periods", label: "Periods", href: "/settings?tab=periods" }]} />
      {tab === "profile" && (() => {
        const current = biz === "new" ? null : sellers.find((x) => (x.id ?? "") === biz) ?? sellers[0];
        return (
          <>
            <BusinessSwitcher sellers={sellers.map((x) => ({ id: x.id, name: x.companyName, gstin: x.gstin, prefix: x.invoicePrefix, logo: x.logoDataUrl }))} active={biz === "new" ? "new" : current?.id ?? ""} canAdd={manage} />
            <ProfileForm key={biz || "main"} profile={JSON.parse(JSON.stringify(current ?? { companyName: "", invoicePrefix: suggestPrefix(sellers.map((x) => x.invoicePrefix)), nextSeq: 1, state: sellers[0]?.state ?? "" }))} canEdit={manage} sellerId={biz === "new" ? "new" : current?.id ?? null} />
          </>
        );
      })()}
      {tab === "app" && <AppSettingsForm settings={JSON.parse(JSON.stringify(settings))} canEdit={manage} />}
      {tab === "team" && <MembersPanel members={JSON.parse(JSON.stringify(members))} me={s.userId ?? ""} canManage={can(s.role, "members.manage")} roles={ROLE_LABEL} />}
      {tab === "periods" && <PeriodsPanel periods={JSON.parse(JSON.stringify(periods))} canLock={can(s.role, "period.lock")} />}
    </div>
  );
}

/** A prefix no other business uses yet: INV2-, INV3-… */
function suggestPrefix(taken: string[]) {
  const set = new Set(taken.map((x) => x.toUpperCase()));
  for (let n = 2; ; n++) if (!set.has(`INV${n}-`)) return `INV${n}-`;
}
