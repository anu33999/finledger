"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { Lock, LockOpen, Plus, Trash2, UserPlus } from "lucide-react";
import { apiFetch } from "@/lib/client";
import { cn } from "@/lib/cn";
import { INDIAN_STATES } from "@/lib/tax";
import { Badge, Button, Card, CardHeader, Dialog, Field, Input, Select, Switch, Textarea, useToast } from "../ui";
import { fmtDate } from "../accounts/accounts-view";

/* eslint-disable @typescript-eslint/no-explicit-any */
function useSave(kind: "profile" | "app") {
  const router = useRouter();
  const toast = useToast();
  const [busy, setBusy] = React.useState(false);
  const [err, setErr] = React.useState<string | null>(null);
  const save = async (data: unknown) => {
    setBusy(true);
    setErr(null);
    try { await apiFetch("/api/settings", { method: "PUT", json: { kind, data } }); toast({ tone: "success", title: "Saved" }); router.refresh(); }
    catch (e) { setErr((e as Error).message); } finally { setBusy(false); }
  };
  return { busy, err, save };
}

export function ProfileForm({ profile, canEdit, sellerId = null }: { profile: any; canEdit: boolean; sellerId?: string | null }) {
  const [f, setF] = React.useState({
    companyName: profile.companyName ?? "", logoDataUrl: profile.logoDataUrl as string | null, address: profile.address ?? "", state: profile.state ?? "", gstin: profile.gstin ?? "", pan: profile.pan ?? "",
    email: profile.email ?? "", phone: profile.phone ?? "", bankDetails: profile.bankDetails ?? "", paymentInstructions: profile.paymentInstructions ?? "", invoicePrefix: profile.invoicePrefix ?? "INV-", defaultTerms: profile.defaultTerms ?? "",
  });
  const base = useSave("profile");
  const router = useRouter();
  const toast = useToast();
  const [busy2, setBusy2] = React.useState(false);
  const [err2, setErr2] = React.useState<string | null>(null);
  const isMain = sellerId === null;
  // Extra businesses go to /api/sellers; the main one keeps using the settings endpoint.
  const save = async (data: typeof f) => {
    if (isMain) return base.save(data);
    setBusy2(true); setErr2(null);
    try {
      if (sellerId === "new") {
        const row = await apiFetch<{ id: string }>("/api/sellers", { method: "POST", json: data });
        toast({ tone: "success", title: "Business added", body: "Pick it in the From menu when you create a sales invoice." });
        router.push(`/settings?biz=${row.id}`);
      } else {
        await apiFetch(`/api/sellers/${sellerId}`, { method: "PATCH", json: data });
        toast({ tone: "success", title: "Saved" });
      }
      router.refresh();
    } catch (e) { setErr2((e as Error).message); } finally { setBusy2(false); }
  };
  const archive = async () => {
    if (!sellerId || sellerId === "new" || !confirm(`Archive ${f.companyName}? It disappears from the From menu. Invoices it already issued keep its details.`)) return;
    try { await apiFetch(`/api/sellers/${sellerId}`, { method: "DELETE" }); toast({ tone: "success", title: "Business archived" }); router.push("/settings"); router.refresh(); }
    catch (e) { toast({ tone: "error", title: (e as Error).message }); }
  };
  const busy = isMain ? base.busy : busy2;
  const err = isMain ? base.err : err2;
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>) => setF({ ...f, [k]: e.target.value });
  const onLogo = (file?: File) => {
    if (!file) return;
    if (!/^image\/(png|jpeg|svg\+xml)$/.test(file.type)) return toast({ tone: "error", title: "Use a PNG, JPG or SVG logo" });
    if (file.size > 280_000) return toast({ tone: "error", title: "Logo must be under 280 KB" });
    const r = new FileReader();
    r.onload = () => setF((x) => ({ ...x, logoDataUrl: String(r.result) }));
    r.readAsDataURL(file);
  };
  return (
    <form onSubmit={(e) => { e.preventDefault(); save(f); }}>
      <fieldset disabled={!canEdit} className="grid gap-5 lg:grid-cols-2">
        <Card className="p-5">
          <CardHeader title="Company" className="px-0 pt-0" />
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Company name" required className="sm:col-span-2"><Input value={f.companyName} onChange={set("companyName")} /></Field>
            <Field label="Logo" className="sm:col-span-2" hint="Shown on invoices and PDFs">
              <div className="flex items-center gap-3">
                {f.logoDataUrl ? <img src={f.logoDataUrl} alt="Logo" className="h-10 w-auto rounded border border-line bg-white p-1" /> : <div className="grid size-10 place-items-center rounded border border-dashed border-line text-[11px] text-faint">None</div>}
                <input type="file" accept="image/png,image/jpeg,image/svg+xml" onChange={(e) => onLogo(e.target.files?.[0])} className="text-[12.5px]" />
                {f.logoDataUrl && <Button type="button" size="sm" variant="ghost" onClick={() => setF({ ...f, logoDataUrl: null })}>Remove</Button>}
              </div>
            </Field>
            <Field label="Address" className="sm:col-span-2"><Textarea rows={3} value={f.address} onChange={set("address")} /></Field>
            <Field label="State" hint="Decides CGST+SGST vs IGST"><Select value={f.state} onChange={set("state")}><option value="">Select</option>{INDIAN_STATES.map((s) => <option key={s.name}>{s.name}</option>)}</Select></Field>
            <Field label="GSTIN"><Input value={f.gstin} onChange={(e) => setF({ ...f, gstin: e.target.value.toUpperCase() })} maxLength={15} /></Field>
            <Field label="PAN"><Input value={f.pan} onChange={(e) => setF({ ...f, pan: e.target.value.toUpperCase() })} maxLength={10} /></Field>
            <Field label="Email"><Input type="email" value={f.email} onChange={set("email")} /></Field>
            <Field label="Phone"><Input value={f.phone} onChange={set("phone")} /></Field>
          </div>
        </Card>
        <Card className="p-5">
          <CardHeader title="Invoices" className="px-0 pt-0" />
          <div className="grid gap-3">
            <Field label="Invoice number prefix" hint={`Next number: ${f.invoicePrefix}${String(profile.nextSeq ?? profile.nextInvoiceSeq ?? 1).padStart(4, "0")}. Each business has its own sequence and never reuses a number.`}><Input value={f.invoicePrefix} onChange={set("invoicePrefix")} maxLength={12} /></Field>
            <Field label="Bank details printed on invoices"><Textarea rows={3} value={f.bankDetails} onChange={set("bankDetails")} placeholder={"Account name\nBank, branch\nA/c no. and IFSC"} /></Field>
            <Field label="Payment instructions"><Textarea rows={2} value={f.paymentInstructions} onChange={set("paymentInstructions")} /></Field>
            <Field label="Default terms"><Textarea rows={3} value={f.defaultTerms} onChange={set("defaultTerms")} /></Field>
          </div>
        </Card>
      </fieldset>
      {err && <div className="mt-4 rounded-xl bg-danger-bg px-3 py-2 text-[13px] text-danger">{err}</div>}
      {canEdit && (
        <div className="mt-4 flex items-center justify-end gap-2">
          {sellerId && sellerId !== "new" && <Button type="button" variant="ghost" className="mr-auto text-danger" onClick={archive}><Trash2 className="size-4" /> Archive business</Button>}
          {sellerId === "new" && <Button type="button" variant="secondary" onClick={() => router.push("/settings")}>Cancel</Button>}
          <Button type="submit" variant="primary" loading={busy}>{sellerId === "new" ? "Add business" : "Save profile"}</Button>
        </div>
      )}
    </form>
  );
}

/** The saved businesses as chips; the form below edits the one picked. */
export function BusinessSwitcher({ sellers, active, canAdd }: { sellers: { id: string | null; name: string; gstin: string | null; prefix: string; logo: string | null }[]; active: string; canAdd: boolean }) {
  return (
    <div className="flex flex-wrap items-center gap-2">
      {sellers.map((x) => {
        const on = (x.id ?? "") === active;
        return (
          <Link key={x.id ?? "main"} href={x.id ? `/settings?biz=${x.id}` : "/settings"} scroll={false}
            className={cn("flex items-center gap-2.5 rounded-2xl px-3 py-2 transition-all", on ? "bg-surface shadow-[var(--shadow-card)] ring-2 ring-ink" : "bg-surface/60 hover:bg-surface hover:shadow-[var(--shadow-card)]")}>
            {x.logo ? <img src={x.logo} alt="" className="size-8 rounded-lg bg-white object-contain p-0.5" /> : <span className="grid size-8 place-items-center rounded-lg bg-hero text-[13px] font-bold text-white">{x.name.slice(0, 1).toUpperCase()}</span>}
            <span className="leading-tight">
              <span className="block text-[13px] font-semibold text-ink">{x.name}{!x.id && <span className="ml-1.5 rounded-full bg-line-soft px-1.5 py-px text-[10.5px] font-medium text-muted">Main</span>}</span>
              <span className="block text-[11.5px] text-muted">{x.gstin || "No GSTIN"} · {x.prefix}</span>
            </span>
          </Link>
        );
      })}
      {canAdd && (
        <Link href="/settings?biz=new" scroll={false} className={cn("flex h-[52px] items-center gap-1.5 rounded-2xl border-2 border-dashed px-4 text-[13px] font-semibold transition-colors", active === "new" ? "border-ink text-ink" : "border-line text-muted hover:border-muted hover:text-ink")}>
          <Plus className="size-4" /> Add business
        </Link>
      )}
    </div>
  );
}

export function AppSettingsForm({ settings, canEdit }: { settings: any; canEdit: boolean }) {
  const [f, setF] = React.useState({ autoReconcile: settings.autoReconcile, autoReconcileMinScore: settings.autoReconcileMinScore, taxRounding: settings.taxRounding, roundOffTotal: settings.roundOffTotal });
  const { busy, err, save } = useSave("app");
  return (
    <Card className="max-w-2xl p-6">
      <fieldset disabled={!canEdit} className="space-y-6">
        <div>
          <div className="text-[14px] font-semibold">Reconciliation</div>
          <div className="mt-3 space-y-3">
            <Switch checked={f.autoReconcile} onChange={(v) => setF({ ...f, autoReconcile: v })} label="Reconcile near-certain matches automatically after a statement import" />
            <Field label="Minimum score for automatic matching" hint="70–100. Automatic matches also need the invoice number in the narration and a clear lead over other candidates."><Input type="number" min={70} max={100} value={f.autoReconcileMinScore} onChange={(e) => setF({ ...f, autoReconcileMinScore: Number(e.target.value) })} className="w-28" /></Field>
          </div>
        </div>
        <div>
          <div className="text-[14px] font-semibold">Tax calculation</div>
          <div className="mt-3 space-y-3">
            <Field label="Round GST"><Select value={f.taxRounding} onChange={(e) => setF({ ...f, taxRounding: e.target.value })} className="w-72"><option value="line">Per line item</option><option value="invoice">On the invoice total per rate</option></Select></Field>
            <Switch checked={f.roundOffTotal} onChange={(v) => setF({ ...f, roundOffTotal: v })} label="Round sales invoice totals to the nearest rupee (shown as a round-off line)" />
          </div>
          <p className="mt-2 text-[12px] text-faint">Changes apply to invoices created or finalised afterwards. Finalised invoices keep their stored figures.</p>
        </div>
        {err && <div className="rounded-xl bg-danger-bg px-3 py-2 text-[13px] text-danger">{err}</div>}
        {canEdit && <div className="flex justify-end"><Button variant="primary" loading={busy} onClick={() => save(f)}>Save preferences</Button></div>}
      </fieldset>
    </Card>
  );
}

export function MembersPanel({ members, me, canManage, roles }: { members: any[]; me: string; canManage: boolean; roles: Record<string, string> }) {
  const router = useRouter();
  const toast = useToast();
  const [open, setOpen] = React.useState(false);
  const [f, setF] = React.useState({ name: "", email: "", role: "accountant", password: "" });
  const [err, setErr] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState(false);
  const add = async () => {
    setBusy(true);
    setErr(null);
    try { await apiFetch("/api/members", { method: "POST", json: f }); toast({ tone: "success", title: "Member saved", body: "Share the temporary password with them privately." }); setOpen(false); setF({ name: "", email: "", role: "accountant", password: "" }); router.refresh(); }
    catch (e) { setErr((e as Error).message); } finally { setBusy(false); }
  };
  const ROLE_HELP: Record<string, string> = { admin: "Everything, including team and settings", finance_manager: "Invoices, payments, banks, tax rates, period locks", accountant: "Invoices, payments, statements and reconciliation", auditor: "Read and export only" };
  return (
    <div className="space-y-4">
      <Card>
        <CardHeader title="Team" description="Each person signs in with their own account. Roles control what they can change." action={canManage && <Button variant="primary" onClick={() => setOpen(true)}><UserPlus className="size-4" /> Add member</Button>} />
        <table className="w-full text-[13px]">
          <thead className="border-y border-line bg-canvas text-left text-[11.5px] text-muted"><tr><th className="px-5 py-2 font-medium">Name</th><th className="px-3 py-2 font-medium">Email</th><th className="px-3 py-2 font-medium">Role</th><th className="px-3 py-2 font-medium">Added</th><th className="px-5 py-2" /></tr></thead>
          <tbody className="divide-y divide-line-soft">
            {members.map((m) => (
              <tr key={m.userId}>
                <td className="px-5 py-3 font-medium">{m.name}{m.userId === me && <span className="ml-1.5 text-[11.5px] text-faint">(you)</span>}</td>
                <td className="px-3 py-3 text-muted">{m.email}</td>
                <td className="px-3 py-3"><Badge tone={m.role === "admin" ? "brand" : "neutral"}>{roles[m.role]}</Badge></td>
                <td className="px-3 py-3 text-muted">{new Date(m.createdAt).toLocaleDateString("en-IN")}</td>
                <td className="px-5 py-3 text-right">{canManage && m.userId !== me && <Button size="sm" variant="ghost" onClick={async () => { if (!confirm(`Remove ${m.name} from this organisation? They will be signed out.`)) return; try { await apiFetch(`/api/members?user=${m.userId}`, { method: "DELETE" }); router.refresh(); } catch (e) { toast({ tone: "error", title: (e as Error).message }); } }}><Trash2 className="size-3.5" /> Remove</Button>}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </Card>
      <Card className="p-5">
        <div className="text-[13.5px] font-semibold">Roles</div>
        <dl className="mt-2 grid gap-2 text-[13px] sm:grid-cols-2">{Object.entries(roles).map(([k, v]) => <div key={k}><dt className="font-medium">{v}</dt><dd className="text-muted">{ROLE_HELP[k]}</dd></div>)}</dl>
      </Card>
      <Dialog open={open} onClose={() => setOpen(false)} title="Add team member" description="If the email already has an account, they are added with this role and the password is ignored." footer={<><Button variant="ghost" onClick={() => setOpen(false)}>Cancel</Button><Button variant="primary" loading={busy} onClick={add}>Add member</Button></>}>
        <div className="grid gap-3">
          <Field label="Name"><Input value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></Field>
          <Field label="Email" required><Input type="email" value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} /></Field>
          <Field label="Role"><Select value={f.role} onChange={(e) => setF({ ...f, role: e.target.value })}>{Object.entries(roles).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</Select></Field>
          <Field label="Temporary password" hint="At least 10 characters"><Input type="password" value={f.password} onChange={(e) => setF({ ...f, password: e.target.value })} autoComplete="new-password" /></Field>
        </div>
        {err && <div className="mt-3 rounded-xl bg-danger-bg px-3 py-2 text-[13px] text-danger">{err}</div>}
      </Dialog>
    </div>
  );
}

export function PeriodsPanel({ periods, canLock }: { periods: any[]; canLock: boolean }) {
  const router = useRouter();
  const toast = useToast();
  const [busy, setBusy] = React.useState<string | null>(null);
  const toggle = async (p: any) => {
    const reason = prompt(p.locked ? `Reason for unlocking ${p.label}?` : `Lock ${p.label}? Invoices, payments and reconciliations dated in it will be blocked. Reason:`);
    if (!reason) return;
    setBusy(p.id);
    try { await apiFetch(`/api/periods/${p.id}`, { method: "POST", json: { locked: !p.locked, reason } }); toast({ tone: "success", title: p.locked ? `${p.label} unlocked` : `${p.label} locked` }); router.refresh(); }
    catch (e) { toast({ tone: "error", title: (e as Error).message }); } finally { setBusy(null); }
  };
  return (
    <Card>
      <CardHeader title="Financial periods" description="Lock a month after it is closed. Nothing dated in a locked period can be created, changed, reversed or reconciled until it is unlocked." />
      <div className="grid gap-2 px-5 pb-5 sm:grid-cols-2 lg:grid-cols-4">
        {periods.map((p) => (
          <div key={p.id} className="flex items-center justify-between rounded-xl border border-line px-3 py-2.5">
            <div>
              <div className="text-[13px] font-medium">{p.label}</div>
              <div className="text-[11.5px] text-faint">{fmtDate(p.startDate)} – {fmtDate(p.endDate)}</div>
            </div>
            {canLock ? (
              <Button size="sm" variant={p.locked ? "secondary" : "ghost"} loading={busy === p.id} onClick={() => toggle(p)}>{p.locked ? <><Lock className="size-3.5" /> Locked</> : <><LockOpen className="size-3.5" /> Open</>}</Button>
            ) : <Badge tone={p.locked ? "warn" : "neutral"}>{p.locked ? "Locked" : "Open"}</Badge>}
          </div>
        ))}
      </div>
    </Card>
  );
}
