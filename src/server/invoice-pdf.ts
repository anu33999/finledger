import { PDFDocument, StandardFonts, rgb } from "pdf-lib";
import type { Seller } from "./sellers";
import { D } from "@/lib/money";
import { ascii, fmt } from "./exports";
import type { getInvoice } from "./invoices";
import * as t from "@/db/schema";

type Detail = Awaited<ReturnType<typeof getInvoice>>;

export async function invoicePdf(d: Detail, profile: Seller) {
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  const page = pdf.addPage([595, 842]);
  const ink = rgb(0.09, 0.14, 0.12);
  const muted = rgb(0.4, 0.45, 0.5);
  const accent = rgb(0.09, 0.09, 0.11);
  const M = 40;
  let y = 800;
  const tx = (s: string, x: number, yy: number, o: { size?: number; f?: typeof font; color?: typeof ink; right?: number } = {}) => {
    const f = o.f ?? font, size = o.size ?? 9, str = ascii(s);
    const w = f.widthOfTextAtSize(str, size);
    page.drawText(str, { x: o.right !== undefined ? o.right - w : x, y: yy, size, font: f, color: o.color ?? ink });
  };
  const wrap = (s: string, x: number, yy: number, width: number, size = 8.5, color = muted) => {
    let cy = yy;
    // Keep the user's line breaks (addresses, bank details); wrap each paragraph to the width.
    for (const para of s.split(/\r?\n/)) {
      let line = "";
      for (const word of ascii(para).split(/\s+/).filter(Boolean)) {
        const next = line ? line + " " + word : word;
        if (font.widthOfTextAtSize(next, size) > width) { page.drawText(line, { x, y: cy, size, font, color }); cy -= size + 3; line = word; }
        else line = next;
      }
      if (line) { page.drawText(line, { x, y: cy, size, font, color }); cy -= size + 3; }
    }
    return cy;
  };
  const inv = d.invoice;
  const title = inv.state === "draft" ? "DRAFT INVOICE" : inv.state === "cancelled" ? "CANCELLED INVOICE" : inv.type === "sales" ? "TAX INVOICE" : "PURCHASE INVOICE (RECORD)";
  // Letterhead template (sales invoices): a strip across the top, or a full page drawn behind everything.
  const lh = inv.type === "sales" ? profile.letterhead : null;
  let lhDrawn = false;
  if (lh) {
    try {
      const bytes = Buffer.from(lh.dataUrl.split(",")[1], "base64");
      const img = lh.dataUrl.startsWith("data:image/png") ? await pdf.embedPng(bytes) : await pdf.embedJpg(bytes);
      const W = 595, H = 842;
      if (lh.mode === "page") {
        page.drawImage(img, { x: 0, y: 0, width: W, height: H });
        y = H * (1 - lh.top / 100) - 14;
      } else {
        let w = W, h = (img.height / img.width) * W;
        if (h > 220) { h = 220; w = (img.width / img.height) * h; }
        page.drawImage(img, { x: (W - w) / 2, y: H - h, width: w, height: h });
        y = H - h - 26;
      }
      lhDrawn = true;
    } catch { /* unreadable image: fall back to the plain header */ }
  }
  if (!lhDrawn && profile.logoDataUrl?.startsWith("data:image/png")) {
    try {
      const img = await pdf.embedPng(Buffer.from(profile.logoDataUrl.split(",")[1], "base64"));
      const s = img.scaleToFit(90, 40);
      page.drawImage(img, { x: M, y: y - s.height + 12, width: s.width, height: s.height });
      y -= s.height + 4;
    } catch { /* ignore bad logo */ }
  }
  const seller = inv.type === "sales" ? { name: profile.companyName, addr: profile.address, gstin: profile.gstin, pan: profile.pan, state: profile.state } : { name: d.party.name, addr: d.party.billingAddress, gstin: d.party.gstin, pan: null, state: d.party.state };
  const buyer = inv.type === "sales" ? d.party : { name: profile.companyName, billingAddress: profile.address, gstin: profile.gstin, state: profile.state };
  if (!lhDrawn) tx(seller.name, M, y, { size: 15, f: bold });
  tx(title, 0, y, { size: 12, f: bold, color: accent, right: 555 });
  y -= 14;
  let ly = lhDrawn ? y + 2 : wrap(seller.addr || "", M, y, 260);
  if (seller.gstin) { tx(`GSTIN: ${seller.gstin}`, M, ly); ly -= 12; }
  if (seller.pan) { tx(`PAN: ${seller.pan}`, M, ly); ly -= 12; }
  if (!lhDrawn && inv.type === "sales" && (profile.email || profile.phone)) { tx([profile.email, profile.phone].filter(Boolean).join("  |  "), M, ly, { color: muted }); ly -= 12; }
  let ry = y;
  const meta: [string, string][] = [["Invoice No", inv.number], ["Issue date", inv.issueDate], ["Due date", inv.dueDate], ...(inv.poNumber ? [["PO No", inv.poNumber] as [string, string]] : []), ...(inv.reference ? [["Reference", inv.reference] as [string, string]] : []), ["Place of supply", inv.placeOfSupply || "-"], ["Currency", inv.currency]];
  for (const [k, v] of meta) { tx(k, 380, ry, { color: muted }); tx(v, 0, ry, { right: 555, f: bold }); ry -= 12; }
  y = Math.min(ly, ry) - 14;
  page.drawLine({ start: { x: M, y }, end: { x: 555, y }, thickness: 0.6, color: rgb(0.85, 0.88, 0.9) });
  y -= 16;
  tx("BILL TO", M, y, { size: 7.5, f: bold, color: muted });
  if (inv.shippingAddress) tx("SHIP TO", 300, y, { size: 7.5, f: bold, color: muted });
  y -= 12;
  tx(buyer.name, M, y, { f: bold, size: 10 });
  let by = wrap(("billingAddress" in buyer ? buyer.billingAddress : "") || "", M, y - 12, 240);
  if (buyer.gstin) { tx(`GSTIN: ${buyer.gstin}`, M, by); by -= 12; }
  if (inv.shippingAddress) wrap(inv.shippingAddress, 300, y, 240);
  y = by - 12;

  // items table
  const cols = [
    { k: "#", x: M, w: 18 }, { k: "Item", x: M + 18, w: 170 }, { k: "HSN/SAC", x: M + 188, w: 50 }, { k: "Qty", x: M + 238, w: 40, r: true },
    { k: "Rate", x: M + 278, w: 62, r: true }, { k: "Disc.", x: M + 340, w: 45, r: true }, { k: "Taxable", x: M + 385, w: 60, r: true }, { k: "GST", x: M + 445, w: 30, r: true }, { k: "Amount", x: M + 475, w: 40, r: true },
  ];
  page.drawRectangle({ x: M, y: y - 4, width: 515, height: 16, color: rgb(0.93, 0.95, 0.94) });
  for (const c of cols) tx(c.k, c.x + 2, y, { f: bold, size: 7.5, right: c.r ? c.x + c.w - 2 : undefined });
  y -= 16;
  d.items.forEach((it, i) => {
    const vals = [String(i + 1), it.name, it.hsnSac ?? "", D(it.quantity).toString() + (it.unit ? " " + it.unit : ""), fmt(it.unitPrice), fmt(it.discount), fmt(it.taxableAmount), `${D(it.taxRatePercent).toString()}%`, fmt(it.total)];
    cols.forEach((c, j) => {
      let s = ascii(vals[j]);
      while (s && font.widthOfTextAtSize(s, 7.5) > c.w - 4) s = s.slice(0, -1);
      tx(s, c.x + 2, y, { size: 7.5, right: c.r ? c.x + c.w - 2 : undefined });
    });
    if (it.description) { y -= 10; tx(it.description.slice(0, 70), M + 20, y, { size: 7, color: muted }); }
    y -= 13;
  });
  page.drawLine({ start: { x: M, y: y + 4 }, end: { x: 555, y: y + 4 }, thickness: 0.5, color: rgb(0.85, 0.88, 0.9) });
  y -= 8;
  const totals: [string, string, boolean?][] = [["Subtotal", inv.subtotal], ...(D(inv.discountTotal).isZero() ? [] : [["Discount", `-${fmt(inv.discountTotal)}`] as [string, string]]), ["Taxable value", inv.taxableTotal]];
  if (!D(inv.cgstTotal).isZero()) totals.push(["CGST", inv.cgstTotal]);
  if (!D(inv.sgstTotal).isZero()) totals.push(["SGST", inv.sgstTotal]);
  if (!D(inv.utgstTotal).isZero()) totals.push(["UTGST", inv.utgstTotal]);
  if (!D(inv.igstTotal).isZero()) totals.push(["IGST", inv.igstTotal]);
  if (!D(inv.additionalCharges).isZero()) totals.push([inv.additionalChargesLabel || "Additional charges", inv.additionalCharges]);
  if (!D(inv.roundOff).isZero()) totals.push(["Round-off", inv.roundOff]);
  totals.push([`Grand total (${inv.currency})`, inv.grandTotal, true]);
  if (!D(d.amountPaid).isZero() || !D(d.amountCredited).isZero()) {
    totals.push(["Paid / credited", `-${fmt(D(d.amountPaid).plus(d.amountCredited).toFixed(2))}`]);
    totals.push(["Balance due", d.status.outstanding, true]);
  }
  for (const [k, v, strong] of totals) {
    tx(k, 360, y, { f: strong ? bold : font, size: strong ? 10 : 9, color: strong ? ink : muted });
    tx(v.startsWith("-") ? v : fmt(v), 0, y, { right: 555, f: strong ? bold : font, size: strong ? 10 : 9 });
    y -= strong ? 15 : 12;
  }
  y -= 10;
  if (d.taxDetails.length) {
    tx("Tax summary", M, y, { f: bold, size: 8 });
    y -= 11;
    for (const tdt of d.taxDetails) { tx(`${tdt.taxRateName} on ${fmt(tdt.taxableAmount)} = ${fmt(tdt.taxAmount)}`, M, y, { size: 7.5, color: muted }); y -= 10; }
    y -= 6;
  }
  if (inv.type === "sales" && (profile.bankDetails || profile.paymentInstructions)) {
    tx("Payment details", M, y, { f: bold, size: 8 });
    y = wrap([profile.bankDetails, profile.paymentInstructions].filter(Boolean).join("\n"), M, y - 11, 500) - 4;
  }
  if (inv.notes) { tx("Notes", M, y, { f: bold, size: 8 }); y = wrap(inv.notes, M, y - 11, 500) - 4; }
  if (inv.terms) { tx("Terms & conditions", M, y, { f: bold, size: 8 }); y = wrap(inv.terms, M, y - 11, 500) - 4; }
  tx("Amounts in " + inv.currency + ". Computer-generated document.", M, lhDrawn && lh?.mode === "page" ? 842 * (lh.bottom / 100) + 10 : 30, { size: 7, color: muted });
  return Buffer.from(await pdf.save());
}
