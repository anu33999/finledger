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
      <div className="w-full max-w-[400px]">
        <div className="mb-6 flex items-center gap-2.5">
          <div className="grid size-8 place-items-center rounded-lg bg-brand font-semibold text-white">F</div>
          <span className="text-[16px] font-semibold">FinLedger</span>
        </div>
        <form onSubmit={submit} className="rounded-2xl border border-line bg-surface p-6 shadow-[var(--shadow-card)]">
          <h1 className="text-[18px] font-semibold">{mode === "login" ? "Sign in" : "Create your workspace"}</h1>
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
          {error && <div className="mt-4 rounded-lg bg-danger-bg px-3 py-2 text-[13px] text-danger" role="alert">{error}</div>}
          <Button type="submit" variant="primary" className="mt-5 w-full" loading={busy}>{mode === "login" ? "Sign in" : "Create workspace"}</Button>
          <p className="mt-4 text-center text-[13px] text-muted">
            {mode === "login" ? <>New here? <Link href="/signup" className="font-medium text-brand hover:underline">Create a workspace</Link></> : <>Already have an account? <Link href="/login" className="font-medium text-brand hover:underline">Sign in</Link></>}
          </p>
        </form>
      </div>
    </div>
  );
}
