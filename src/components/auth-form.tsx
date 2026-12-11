"use client";

import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { apiFetch } from "@/lib/client";
import { INDIAN_STATES } from "@/lib/tax";
import { Button, Field, Input, Select } from "./ui";

export function AuthForm({ mode }: { mode: "login" | "signup" }) {
  const router = useRouter();
  const [f, setF] = React.useState({ email: "", password: "", name: "", companyName: "", state: "" });
  const [error, setError] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState(false);
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => setF({ ...f, [k]: e.target.value });
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await apiFetch(`/api/auth/${mode}`, { method: "POST", json: f });
      router.push("/accounts");
      router.refresh();
    } catch (err) {
      setError((err as Error).message);
      setBusy(false);
    }
  };
  return (
    <div className="grid min-h-screen place-items-center bg-canvas p-4">
      <div className="grid w-full max-w-[920px] gap-3.5 md:grid-cols-[minmax(0,1fr)_420px]">
        <div className="bento-rise hidden flex-col rounded-[22px] bg-brand p-8 text-white md:flex">
          <div className="flex items-center gap-2.5">
            <div className="grid size-9 place-items-center rounded-xl bg-white text-[15px] font-bold text-brand">F</div>
            <span className="text-[16px] font-bold tracking-tight">FinLedger</span>
          </div>
          <div className="mt-auto pt-16">
            <div className="text-[32px] leading-[1.1] font-bold tracking-[-0.03em]">Invoices, bank and GST<br />in one ledger.</div>
            <p className="mt-3 max-w-[340px] text-[14px] text-white/60">Raise invoices, match bank statements and see what you owe in GST, without spreadsheets.</p>
          </div>
          <div className="mt-8 grid grid-cols-3 gap-2.5 text-[12.5px]">
            <div className="rounded-2xl bg-[#dcf2e3] p-3.5 text-[#17804a]"><div className="text-[18px] font-bold">Auto</div>invoice numbers</div>
            <div className="rounded-2xl bg-[#fbefd2] p-3.5 text-[#8a5f05]"><div className="text-[18px] font-bold">Match</div>bank entries</div>
            <div className="rounded-2xl bg-[#ede8fd] p-3.5 text-[#6d28d9]"><div className="text-[18px] font-bold">GST</div>reports</div>
          </div>
        </div>
        <form onSubmit={submit} className="bento-rise rounded-[22px] bg-surface p-7 shadow-[var(--shadow-card)] [animation-delay:0.08s]">
          <div className="mb-6 flex items-center gap-2.5 md:hidden">
            <div className="grid size-8 place-items-center rounded-xl bg-brand font-semibold text-white">F</div>
            <span className="text-[16px] font-semibold">FinLedger</span>
          </div>
          <h1 className="text-[26px] font-bold tracking-[-0.03em]">{mode === "login" ? "Sign in" : "Create your workspace"}</h1>
          <p className="mt-1 mb-5 text-[13px] text-muted">{mode === "login" ? "Invoices, bank reconciliation and GST in one ledger." : "You will be the administrator of a new organisation."}</p>
          <div className="space-y-3.5">
            {mode === "signup" && (
              <>
                <Field label="Your name" required><Input value={f.name} onChange={set("name")} required autoComplete="name" /></Field>
                <Field label="Company name" required><Input value={f.companyName} onChange={set("companyName")} required autoComplete="organization" /></Field>
                <Field label="State of registration" hint="Decides CGST+SGST vs IGST on your invoices">
                  <Select value={f.state} onChange={set("state")}>
                    <option value="">Select state</option>
                    {INDIAN_STATES.map((s) => <option key={s.name}>{s.name}</option>)}
                  </Select>
                </Field>
              </>
            )}
            <Field label="Email" required><Input type="email" value={f.email} onChange={set("email")} required autoComplete="email" /></Field>
            <Field label="Password" required hint={mode === "signup" ? "At least 10 characters" : undefined}>
              <Input type="password" value={f.password} onChange={set("password")} required minLength={mode === "signup" ? 10 : 1} autoComplete={mode === "login" ? "current-password" : "new-password"} />
            </Field>
          </div>
          {error && <div className="mt-4 rounded-xl bg-danger-bg px-3 py-2 text-[13px] text-danger" role="alert">{error}</div>}
          <Button type="submit" variant="primary" className="mt-5 w-full" loading={busy}>{mode === "login" ? "Sign in" : "Create workspace"}</Button>
          <p className="mt-4 text-center text-[13px] text-muted">
            {mode === "login" ? <>New here? <Link href="/signup" className="font-medium text-brand hover:underline">Create a workspace</Link></> : <>Already have an account? <Link href="/login" className="font-medium text-brand hover:underline">Sign in</Link></>}
          </p>
        </form>
      </div>
    </div>
  );
}
