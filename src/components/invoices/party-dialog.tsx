"use client";

import * as React from "react";
import { apiFetch } from "@/lib/client";
import { INDIAN_STATES, stateFromGstin } from "@/lib/tax";
import { Button, Dialog, Field, Input, Select, Textarea } from "../ui";

export type PartyLite = { id: string; kind: string; name: string; gstin: string | null; state: string; country: string; billingAddress: string; email: string | null };

export function PartyDialog({ open, onClose, kind, onCreated, initialName }: { open: boolean; onClose: () => void; kind: "customer" | "vendor"; onCreated: (p: PartyLite) => void; initialName?: string }) {
  const empty = { name: "", companyName: "", email: "", phone: "", gstin: "", state: "", country: "India", billingAddress: "", shippingAddress: "" };
  const [f, setF] = React.useState(empty);
  const [err, setErr] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState(false);
  React.useEffect(() => { if (open) { setF({ ...empty, name: initialName ?? "" }); setErr(null); } }, [open]); // eslint-disable-line react-hooks/exhaustive-deps
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>) => {
    const v = e.target.value;
    setF((x) => {
      const n = { ...x, [k]: v };
      if (k === "gstin" && !x.state) { const st = stateFromGstin(v.toUpperCase()); if (st) n.state = st; }
      return n;
    });
  };
  const save = async () => {
    setBusy(true);
    setErr(null);
    try {
      const p = await apiFetch<PartyLite>("/api/parties", { method: "POST", json: { ...f, kind } });
      onCreated(p);
      onClose();
    } catch (e) { setErr((e as Error).message); } finally { setBusy(false); }
  };
  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={kind === "customer" ? "New customer" : "New vendor"}
      description="GSTIN and state decide whether CGST+SGST or IGST applies."
      footer={<><Button variant="ghost" onClick={onClose}>Cancel</Button><Button variant="primary" loading={busy} onClick={save}>Save {kind}</Button></>}
    >
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Name" required className="sm:col-span-2"><Input value={f.name} onChange={set("name")} autoFocus /></Field>
        <Field label="Company name"><Input value={f.companyName} onChange={set("companyName")} /></Field>
        <Field label="GSTIN" hint="15 characters; state is filled from it"><Input value={f.gstin} onChange={set("gstin")} className="uppercase" maxLength={15} /></Field>
        <Field label="Email"><Input type="email" value={f.email} onChange={set("email")} /></Field>
        <Field label="Phone"><Input value={f.phone} onChange={set("phone")} /></Field>
        <Field label="State">
          <Select value={f.state} onChange={set("state")}>
            <option value="">Select state</option>
            {INDIAN_STATES.map((s) => <option key={s.name}>{s.name}</option>)}
          </Select>
        </Field>
        <Field label="Country"><Input value={f.country} onChange={set("country")} /></Field>
        <Field label="Billing address" className="sm:col-span-2"><Textarea rows={2} value={f.billingAddress} onChange={set("billingAddress")} /></Field>
      </div>
      {err && <div className="mt-3 rounded-lg bg-danger-bg px-3 py-2 text-[13px] text-danger">{err}</div>}
    </Dialog>
  );
}
