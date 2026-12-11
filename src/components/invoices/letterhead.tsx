"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import { Check, ImagePlus, Stamp, Trash2, Upload } from "lucide-react";
import { cn } from "@/lib/cn";
import { apiFetch } from "@/lib/client";
import { guessMode, type Letterhead } from "@/lib/letterhead";
import { Button, Dialog, Segmented, useToast } from "../ui";

const A4 = 297 / 210;

/**
 * The invoice "paper". With a letterhead it either shows the header strip across the top,
 * or uses the full-page artwork as the page and keeps the invoice inside the clear area.
 */
export function LetterheadPaper({ lh, className, pad, children }: { lh: Letterhead | null | undefined; className?: string; pad: string; children: React.ReactNode }) {
  if (!lh) return <div className={cn(className, pad)}>{children}</div>;
  if (lh.mode === "header")
    return (
      <div className={cn("overflow-hidden", className)}>
        <img src={lh.dataUrl} alt="Letterhead" className="block h-auto w-full" />
        <div className={pad}>{children}</div>
      </div>
    );
  return (
    <div className={cn("lh-page relative overflow-hidden", className)} style={{ backgroundImage: `url(${lh.dataUrl})`, backgroundSize: "100% 100%", backgroundRepeat: "no-repeat" }}>
      <div className={pad} style={{ paddingTop: `${lh.top * A4}%`, paddingBottom: `${lh.bottom * A4}%` }}>{children}</div>
    </div>
  );
}

/** Opens the letterhead window. Shown on Create invoice and View invoice. */
export function LetterheadButton({ letterhead, canEdit, sellerId = null }: { letterhead: Letterhead | null | undefined; canEdit: boolean; sellerId?: string | null }) {
  const [open, setOpen] = React.useState(false);
  if (!canEdit && !letterhead) return null;
  return (
    <>
      <Button variant="secondary" size="sm" onClick={() => setOpen(true)} disabled={!canEdit} title={canEdit ? undefined : "Ask an administrator to change the letterhead"}>
        <Stamp className="size-3.5" />
        {letterhead ? "Letterhead" : "Add letterhead"}
        {letterhead && <span className="ml-0.5 size-1.5 rounded-full bg-paid" />}
      </Button>
      {open && <LetterheadDialog current={letterhead ?? null} onClose={() => setOpen(false)} sellerId={sellerId} />}
    </>
  );
}

/** Reads an image file, scales very large scans down, and returns a data URL with its size. */
async function readImage(file: File): Promise<{ dataUrl: string; width: number; height: number }> {
  const raw = await new Promise<string>((res, rej) => {
    const r = new FileReader();
    r.onload = () => res(String(r.result));
    r.onerror = () => rej(new Error("Could not read the file"));
    r.readAsDataURL(file);
  });
  const img = await new Promise<HTMLImageElement>((res, rej) => {
    const i = new Image();
    i.onload = () => res(i);
    i.onerror = () => rej(new Error("That file is not an image we can read"));
    i.src = raw;
  });
  const MAX = 1800;
  if (img.naturalWidth <= MAX && raw.length < 2_400_000) return { dataUrl: raw, width: img.naturalWidth, height: img.naturalHeight };
  const scale = Math.min(1, MAX / img.naturalWidth);
  const c = document.createElement("canvas");
  c.width = Math.round(img.naturalWidth * scale);
  c.height = Math.round(img.naturalHeight * scale);
  const g = c.getContext("2d")!;
  g.fillStyle = "#fff";
  g.fillRect(0, 0, c.width, c.height);
  g.drawImage(img, 0, 0, c.width, c.height);
  return { dataUrl: c.toDataURL("image/jpeg", 0.88), width: c.width, height: c.height };
}

function LetterheadDialog({ current, onClose, sellerId }: { current: Letterhead | null; onClose: () => void; sellerId: string | null }) {
  const router = useRouter();
  const toast = useToast();
  const input = React.useRef<HTMLInputElement>(null);
  const [lh, setLh] = React.useState<Letterhead | null>(current);
  const [busy, setBusy] = React.useState<"save" | "remove" | null>(null);
  const [drag, setDrag] = React.useState(false);

  const pick = async (file?: File) => {
    if (!file) return;
    if (!/^image\/(png|jpeg)$/.test(file.type)) return toast({ tone: "error", title: "Use a PNG or JPG", body: "Export your letterhead as an image first (PDF and Word files can be saved as PNG)." });
    try {
      const img = await readImage(file);
      const mode = guessMode(img.width, img.height);
      setLh({ dataUrl: img.dataUrl, mode, top: mode === "page" ? 18 : 0, bottom: mode === "page" ? 10 : 0, fileName: file.name });
    } catch (e) {
      toast({ tone: "error", title: (e as Error).message });
    }
  };

  const save = async () => {
    if (!lh) return;
    setBusy("save");
    try {
      await apiFetch("/api/settings", { method: "PUT", json: { kind: "letterhead", sellerId, data: { dataUrl: lh.dataUrl, mode: lh.mode, top: lh.top, bottom: lh.bottom, fileName: lh.fileName } } });
      toast({ tone: "success", title: "Letterhead template saved", body: "Every sales invoice, PDF and print now uses it." });
      router.refresh();
      onClose();
    } catch (e) {
      toast({ tone: "error", title: "Could not save the letterhead", body: (e as Error).message });
      setBusy(null);
    }
  };

  const remove = async () => {
    setBusy("remove");
    try {
      await apiFetch("/api/settings", { method: "PUT", json: { kind: "letterhead", sellerId, data: null } });
      toast({ tone: "success", title: "Letterhead removed", body: "Invoices go back to the plain template." });
      router.refresh();
      onClose();
    } catch (e) {
      toast({ tone: "error", title: "Could not remove the letterhead", body: (e as Error).message });
      setBusy(null);
    }
  };

  const changed = JSON.stringify(lh) !== JSON.stringify(current);
  return (
    <Dialog
      open
      wide
      onClose={onClose}
      title="Letterhead"
      description="Upload once. Every sales invoice then uses it on screen, in PDFs and in print."
      footer={
        <>
          {current && <Button variant="ghost" className="mr-auto text-danger" loading={busy === "remove"} onClick={remove}><Trash2 className="size-4" /> Remove letterhead</Button>}
          {!(current && !changed) && <Button variant="secondary" onClick={onClose}>Cancel</Button>}
          {current && !changed ? <Button variant="secondary" onClick={onClose}><Check className="size-4 text-paid" /> Saved</Button> : <Button variant="primary" disabled={!lh} loading={busy === "save"} onClick={save}>Save template</Button>}
        </>
      }
    >
      <input ref={input} type="file" accept="image/png,image/jpeg" className="hidden" onChange={(e) => pick(e.target.files?.[0])} />
      <div className="grid gap-5 md:grid-cols-[minmax(0,1fr)_210px]">
        <div className="space-y-4">
          <button
            type="button"
            onClick={() => input.current?.click()}
            onDragOver={(e) => { e.preventDefault(); setDrag(true); }}
            onDragLeave={() => setDrag(false)}
            onDrop={(e) => { e.preventDefault(); setDrag(false); pick(e.dataTransfer.files?.[0]); }}
            className={cn("flex w-full items-center gap-3.5 rounded-2xl border-2 border-dashed px-4 py-4 text-left transition-colors", drag ? "border-ink bg-line-soft" : "border-line hover:border-[#cfc9bc] hover:bg-line-soft/60")}
          >
            <span className="grid size-11 shrink-0 place-items-center rounded-full bg-line-soft">{lh ? <ImagePlus className="size-5" /> : <Upload className="size-5" />}</span>
            <span className="min-w-0">
              <span className="block text-[14px] font-semibold">{lh ? "Replace letterhead" : "Upload your letterhead"}</span>
              <span className="block truncate text-[12.5px] text-muted">{lh?.fileName ? lh.fileName : "PNG or JPG. A top strip, or a full A4 page with header and footer."}</span>
            </span>
          </button>

          {lh && (
            <div className="space-y-4">
              <div>
                <div className="mb-2 text-[13px] font-medium text-ink-2">What did you upload?</div>
                <Segmented
                  value={lh.mode}
                  onChange={(m) => setLh({ ...lh, mode: m, top: m === "page" ? (lh.top || 18) : 0, bottom: m === "page" ? (lh.bottom || 10) : 0 })}
                  options={[{ value: "header", label: "Top strip" }, { value: "page", label: "Full A4 page" }]}
                />
                <p className="mt-2 text-[12.5px] text-muted">{lh.mode === "header" ? "The strip goes across the top and the invoice starts under it." : "The page is used as the background. Set how much space your header and footer need."}</p>
              </div>
              {lh.mode === "page" && (
                <div className="grid gap-4 sm:grid-cols-2">
                  <Slider label="Space for header" value={lh.top} max={45} onChange={(v) => setLh({ ...lh, top: v })} />
                  <Slider label="Space for footer" value={lh.bottom} max={40} onChange={(v) => setLh({ ...lh, bottom: v })} />
                </div>
              )}
              <p className="rounded-xl bg-line-soft px-3.5 py-2.5 text-[12.5px] text-ink-2">Your company name and address come from the letterhead, so they are hidden on the invoice. Your GSTIN still prints, as GST rules require.</p>
            </div>
          )}
        </div>

        <div>
          <div className="mb-2 text-[12px] font-medium text-muted">Preview</div>
          <MiniInvoice lh={lh} />
        </div>
      </div>
    </Dialog>
  );
}

function Slider({ label, value, max, onChange }: { label: string; value: number; max: number; onChange: (v: number) => void }) {
  return (
    <label className="block">
      <div className="mb-1.5 flex justify-between text-[12.5px]"><span className="font-medium text-ink-2">{label}</span><span className="tnum text-muted">{value}% of page</span></div>
      <input type="range" min={0} max={max} value={value} onChange={(e) => onChange(Number(e.target.value))} className="w-full accent-[#1d1d1b]" />
    </label>
  );
}

/** Small A4 sketch of an invoice on the chosen letterhead. */
function MiniInvoice({ lh }: { lh: Letterhead | null }) {
  const lines = (
    <div className="space-y-[6%] px-[8%] py-[6%]">
      <div className="flex justify-between"><div className="h-1.5 w-1/3 rounded bg-[#d9d4c8]" /><div className="h-2 w-1/4 rounded bg-ink" /></div>
      <div className="h-6 rounded bg-[#f1eee8]" />
      {[0, 1, 2, 3].map((i) => <div key={i} className="flex gap-1.5"><div className="h-1 flex-1 rounded bg-[#e6e2d9]" /><div className="h-1 w-1/5 rounded bg-[#e6e2d9]" /></div>)}
      <div className="ml-auto h-2 w-1/3 rounded bg-[#d9d4c8]" />
    </div>
  );
  return (
    <div className="aspect-[210/297] w-full overflow-hidden rounded-xl bg-white shadow-[0_8px_24px_-12px_rgb(29_29_27/0.35)] ring-1 ring-line">
      {!lh ? (
        <div className="grid h-full place-items-center px-6 text-center text-[12px] text-faint">Your letterhead will show here</div>
      ) : lh.mode === "header" ? (
        <>
          <img src={lh.dataUrl} alt="" className="block h-auto w-full" />
          {lines}
        </>
      ) : (
        <div className="relative h-full" style={{ backgroundImage: `url(${lh.dataUrl})`, backgroundSize: "100% 100%" }}>
          <div className="absolute inset-x-0 border-y border-dashed border-[#2f6fb2]/60 bg-[#2f6fb2]/5" style={{ top: `${lh.top}%`, bottom: `${lh.bottom}%` }}>{lines}</div>
        </div>
      )}
    </div>
  );
}
