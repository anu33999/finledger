"use client";

import * as React from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { AnimatePresence, motion } from "motion/react";
import { Bell, ChevronsLeft, ChevronsRight, FileText, Landmark, LayoutDashboard, LogOut, Menu, Percent, ScrollText, Search, Settings, X, Plus } from "lucide-react";
import { cn } from "@/lib/cn";
import { apiFetch } from "@/lib/client";
import { ToastProvider } from "./ui";
import { CommandSearch } from "./command-search";

const NAV = [
  { href: "/accounts", label: "Accounts", icon: LayoutDashboard },
  { href: "/invoices", label: "Invoices", icon: FileText },
  { href: "/bank", label: "Bank", icon: Landmark },
  { href: "/gst", label: "GST", icon: Percent },
];

/** Title shown in the top bar for each section, so pages need no separate title block. */
const PAGE_TITLES: { prefix: string; title: string; sub: string }[] = [
  { prefix: "/accounts", title: "Accounts", sub: "Overview, ledger and journal" },
  { prefix: "/invoices", title: "Invoices", sub: "Sales and purchase invoices" },
  { prefix: "/bank", title: "Bank", sub: "Accounts, statements and reconciliation" },
  { prefix: "/gst", title: "GST", sub: "Tax summary, rates and reports" },
  { prefix: "/settings", title: "Settings", sub: "Business profile, team and preferences" },
  { prefix: "/audit", title: "Audit log", sub: "Every change, who made it and when" },
];

type Notif = { id: string; title: string; body: string; link: string | null; severity: string; readAt: string | null; createdAt: string };

export function Shell({ children, user, org, fyStart, canWrite }: { children: React.ReactNode; user: { name: string; email: string; role: string }; org: { name: string; isDemo: boolean }; fyStart: number; canWrite: boolean }) {
  const path = usePathname();
  const router = useRouter();
  const [collapsed, setCollapsed] = React.useState(false);
  const [mobile, setMobile] = React.useState(false);
  const [searchOpen, setSearchOpen] = React.useState(false);
  const [profile, setProfile] = React.useState(false);
  const [bell, setBell] = React.useState(false);
  const [notifs, setNotifs] = React.useState<{ rows: Notif[]; unread: number }>({ rows: [], unread: 0 });

  React.useEffect(() => {
    setCollapsed(localStorage.getItem("fl.sidebar") === "1");
  }, []);
  React.useEffect(() => setMobile(false), [path]);
  React.useEffect(() => {
    const k = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") { e.preventDefault(); setSearchOpen(true); }
    };
    window.addEventListener("keydown", k);
    return () => window.removeEventListener("keydown", k);
  }, []);
  const loadNotifs = React.useCallback(() => apiFetch<{ rows: Notif[]; unread: number }>("/api/notifications").then(setNotifs).catch(() => {}), []);
  React.useEffect(() => { loadNotifs(); const i = setInterval(loadNotifs, 60_000); return () => clearInterval(i); }, [loadNotifs, path]);

  const toggle = () => { setCollapsed((c) => { localStorage.setItem("fl.sidebar", c ? "0" : "1"); return !c; }); };
  const fyOptions = Array.from({ length: 5 }, (_, i) => fyStart + 1 - i).filter((y) => y >= 2020);
  const setFy = async (y: number) => { await apiFetch("/api/fy", { method: "POST", json: { year: y } }); router.refresh(); };

  const sidebar = (
    <div className="flex h-full flex-col">
      <div className={cn("flex items-center gap-3 px-5 pt-5 pb-6", collapsed && "justify-center px-0")}>
        <div className="grid size-9 shrink-0 place-items-center rounded-xl bg-brand text-[15px] font-bold text-white">{org.name.slice(0, 1).toUpperCase()}</div>
        {!collapsed && (
          <div className="min-w-0 leading-tight">
            <div className="truncate text-[14px] font-bold tracking-tight">{org.name}</div>
            <div className="truncate text-[12px] text-muted">FinLedger</div>
          </div>
        )}
      </div>
      <nav className={cn("flex flex-col gap-1 px-3", collapsed && "px-2")}>
        {NAV.map((n) => {
          const active = path.startsWith(n.href);
          return (
            <Link key={n.href} href={n.href} title={collapsed ? n.label : undefined} className={cn("relative flex h-10 items-center gap-3 rounded-xl px-3 text-[14px] transition-colors", active ? "font-semibold text-ink" : "font-medium text-[#55534d] hover:text-ink", collapsed && "justify-center px-0")}>
              {active && <motion.span layoutId="nav-active" className="absolute inset-0 rounded-xl bg-surface shadow-[0_1px_2px_rgb(29_29_27/0.06),0_6px_16px_-10px_rgb(29_29_27/0.25)]" transition={{ type: "spring", stiffness: 420, damping: 34 }} />}
              <n.icon className="relative size-[18px]" strokeWidth={active ? 2.2 : 1.8} />
              {!collapsed && <span className="relative">{n.label}</span>}
            </Link>
          );
        })}
      </nav>
      <div className="mt-auto p-3">
        <button onClick={toggle} className={cn("hidden h-9 w-full items-center gap-2 rounded-xl px-3 text-[12.5px] text-muted hover:bg-line-soft lg:flex", collapsed && "justify-center px-0")} aria-label={collapsed ? "Expand sidebar" : "Collapse sidebar"}>
          {collapsed ? <ChevronsRight className="size-4" /> : <><ChevronsLeft className="size-4" /> Collapse</>}
        </button>
        <div className={cn("mt-1 flex items-center gap-2.5 rounded-2xl bg-[#e7e3da] px-2.5 py-2.5", collapsed && "justify-center bg-transparent px-0")}>
          <div className="grid size-8 shrink-0 place-items-center rounded-full bg-brand text-[11px] font-semibold text-white">{user.name.split(" ").map((x) => x[0]).slice(0, 2).join("").toUpperCase()}</div>
          {!collapsed && (
            <div className="min-w-0 leading-tight">
              <div className="truncate text-[12.5px] font-semibold">{user.name}</div>
              <div className="truncate text-[11px] text-faint">{user.role}</div>
            </div>
          )}
        </div>
      </div>
    </div>
  );

  const pageTitle = PAGE_TITLES.find((t) => path.startsWith(t.prefix));
  return (
    <ToastProvider>
      <div className="flex min-h-screen">
        <motion.aside animate={{ width: collapsed ? 72 : 240 }} transition={{ type: "spring", stiffness: 320, damping: 34 }} className="sticky top-0 hidden h-screen shrink-0 bg-canvas lg:block">
          {sidebar}
        </motion.aside>
        <AnimatePresence>
          {mobile && (
            <div className="fixed inset-0 z-50 lg:hidden">
              <motion.div className="absolute inset-0 bg-ink/25" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} onClick={() => setMobile(false)} />
              <motion.aside className="absolute inset-y-0 left-0 w-64 bg-canvas" initial={{ x: -260 }} animate={{ x: 0 }} exit={{ x: -260 }} transition={{ duration: 0.2 }}>
                <button className="absolute top-3.5 right-3 rounded-md p-1 text-muted" onClick={() => setMobile(false)} aria-label="Close menu"><X className="size-4" /></button>
                {sidebar}
              </motion.aside>
            </div>
          )}
        </AnimatePresence>

        <div className="flex min-w-0 flex-1 flex-col">
          <header className="sticky top-0 z-30 flex h-[68px] items-center gap-3 bg-canvas/85 px-4 backdrop-blur-md lg:pr-6 lg:pl-2">
            <button className="rounded-md p-1.5 text-muted hover:bg-line-soft lg:hidden" onClick={() => setMobile(true)} aria-label="Open menu"><Menu className="size-5" /></button>
            {pageTitle && (
              <div className="min-w-0 shrink-0 leading-tight">
                <h1 className="text-[22px] font-bold tracking-[-0.03em] text-ink">{pageTitle.title}</h1>
                <div className="hidden truncate text-[12px] text-muted md:block">{pageTitle.sub}</div>
              </div>
            )}
            {org.isDemo && <span className="hidden shrink-0 rounded-full bg-[#fbefd2] px-2.5 py-1 text-[11.5px] font-semibold text-[#8a5f05] md:inline" title="Demonstration data. This workspace is separate from real business records.">Demo data</span>}
            <button onClick={() => setSearchOpen(true)} className="mx-auto flex h-10 w-full min-w-0 max-w-[420px] items-center gap-2 rounded-xl bg-surface px-3.5 text-[13px] text-faint shadow-[var(--shadow-card)] transition-shadow hover:shadow-[0_4px_14px_-6px_rgb(29_29_27/0.2)]">
              <Search className="size-3.5" />
              <span className="truncate">Search invoices, customers, UTR, GSTIN…</span>
              <kbd className="ml-auto hidden rounded border border-line bg-surface px-1.5 text-[10.5px] text-muted sm:block">⌘K</kbd>
            </button>
            <div className="flex shrink-0 items-center gap-1.5">
              {!path.startsWith("/invoices") && <Link href="/invoices?tab=create" className="hidden h-10 items-center gap-1.5 rounded-xl bg-brand px-4 text-[13.5px] font-semibold text-white shadow-[0_6px_16px_-8px_rgb(29_29_27/0.6)] transition-transform hover:-translate-y-px active:scale-[0.97] md:inline-flex"><Plus className="size-4" /> New invoice</Link>}
              <select value={fyStart} onChange={(e) => setFy(Number(e.target.value))} className="hidden h-10 rounded-xl bg-surface px-3 text-[13px] font-medium text-ink shadow-[var(--shadow-card)] sm:block" aria-label="Financial year">
                {fyOptions.map((y) => <option key={y} value={y}>FY {y}-{String((y + 1) % 100).padStart(2, "0")}</option>)}
              </select>
              <div className="relative">
                <button onClick={() => { setBell((b) => !b); setProfile(false); }} className="relative grid size-10 place-items-center rounded-xl bg-surface text-muted shadow-[var(--shadow-card)] hover:text-ink" aria-label="Notifications">
                  <Bell className="size-[18px]" />
                  {notifs.unread > 0 && <span className="absolute top-1.5 right-1.5 grid min-w-4 place-items-center rounded-full bg-danger px-1 text-[9.5px] font-semibold text-white">{notifs.unread > 9 ? "9+" : notifs.unread}</span>}
                </button>
                <AnimatePresence>
                  {bell && (
                    <motion.div initial={{ opacity: 0, y: -4 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -4 }} transition={{ duration: 0.15 }} className="absolute right-0 mt-2 w-[360px] max-w-[calc(100vw-2rem)] overflow-hidden rounded-[20px] bg-surface shadow-[var(--shadow-pop)]">
                      <div className="flex items-center justify-between border-b border-line px-4 py-2.5">
                        <span className="text-[13px] font-semibold">Notifications</span>
                        {notifs.unread > 0 && <button className="text-[12px] text-brand hover:underline" onClick={async () => { await apiFetch("/api/notifications", { method: "POST", json: {} }); loadNotifs(); }}>Mark all read</button>}
                      </div>
                      <div className="max-h-[420px] overflow-y-auto">
                        {notifs.rows.length === 0 && <div className="px-4 py-8 text-center text-[13px] text-muted">You are all caught up.</div>}
                        {notifs.rows.map((n) => (
                          <button key={n.id} onClick={async () => { setBell(false); if (!n.readAt) await apiFetch("/api/notifications", { method: "POST", json: { ids: [n.id] } }); loadNotifs(); if (n.link) router.push(n.link); }} className={cn("flex w-full gap-3 border-b border-line-soft px-4 py-3 text-left last:border-0 hover:bg-canvas", !n.readAt && "bg-brand-50/40")}>
                            <span className={cn("mt-1.5 size-2 shrink-0 rounded-full", n.severity === "error" ? "bg-danger" : n.severity === "warning" ? "bg-pending" : n.severity === "success" ? "bg-paid" : "bg-partial")} />
                            <span className="min-w-0">
                              <span className="block text-[13px] font-medium">{n.title}</span>
                              {n.body && <span className="mt-0.5 block text-[12px] text-muted">{n.body}</span>}
                              <span className="mt-1 block text-[11px] text-faint">{new Date(n.createdAt).toLocaleString("en-IN", { dateStyle: "medium", timeStyle: "short" })}</span>
                            </span>
                          </button>
                        ))}
                      </div>
                    </motion.div>
                  )}
                </AnimatePresence>
              </div>
              <div className="relative">
                <button onClick={() => { setProfile((p) => !p); setBell(false); }} className="grid size-10 place-items-center rounded-full bg-brand text-[11.5px] font-semibold text-white hover:bg-brand-600" aria-label="Profile menu">
                  {user.name.split(" ").map((x) => x[0]).slice(0, 2).join("").toUpperCase()}
                </button>
                <AnimatePresence>
                  {profile && (
                    <motion.div initial={{ opacity: 0, y: -4 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -4 }} transition={{ duration: 0.15 }} className="absolute right-0 mt-2 w-60 rounded-[20px] bg-surface p-1.5 shadow-[var(--shadow-pop)]" onMouseLeave={() => setProfile(false)}>
                      <div className="px-2.5 py-2">
                        <div className="text-[13px] font-semibold">{user.name}</div>
                        <div className="text-[12px] text-muted">{user.email}</div>
                        <div className="mt-1 text-[11.5px] text-faint">{org.name} · {user.role}</div>
                      </div>
                      <div className="my-1 h-px bg-line" />
                      <MenuLink href="/settings" icon={Settings} label="Settings, team & periods" onClick={() => setProfile(false)} />
                      <MenuLink href="/audit" icon={ScrollText} label="Audit log" onClick={() => setProfile(false)} />
                      <div className="my-1 h-px bg-line" />
                      <button onClick={async () => { await apiFetch("/api/auth/logout", { method: "POST", json: {} }); router.push("/login"); router.refresh(); }} className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-[13px] text-ink-2 hover:bg-canvas">
                        <LogOut className="size-4 text-muted" /> Sign out
                      </button>
                    </motion.div>
                  )}
                </AnimatePresence>
              </div>
            </div>
          </header>
          <main className="w-full max-w-[1680px] flex-1 px-4 pt-1 pb-8 lg:pr-6 lg:pl-2">
            <motion.div key={path} initial={{ opacity: 0, y: 12, filter: "blur(8px)" }} animate={{ opacity: 1, y: 0, filter: "blur(0px)", transitionEnd: { filter: "none" } }} transition={{ duration: 0.55, ease: [0.16, 1, 0.3, 1] }}>
              {children}
            </motion.div>
          </main>
        </div>
      </div>
      <CommandSearch open={searchOpen} onClose={() => setSearchOpen(false)} />
    </ToastProvider>
  );
}

function MenuLink({ href, icon: Icon, label, onClick }: { href: string; icon: React.ElementType; label: string; onClick: () => void }) {
  return (
    <Link href={href} onClick={onClick} className="flex items-center gap-2.5 rounded-lg px-2.5 py-2 text-[13px] text-ink-2 hover:bg-canvas">
      <Icon className="size-4 text-muted" /> {label}
    </Link>
  );
}
