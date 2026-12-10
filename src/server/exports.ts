import { PDFDocument, StandardFonts, rgb, type PDFFont, type PDFPage } from "pdf-lib";
import { D } from "@/lib/money";

export interface Column {
  key: string;
  label: string;
  money?: boolean;
}
export interface Table {
  title: string;
  subtitle?: string;
  columns: Column[];
  rows: Record<string, unknown>[];
  totals?: Record<string, string>;
}

const cell = (v: unknown) => (v === null || v === undefined ? "" : v instanceof Date ? v.toISOString().slice(0, 10) : String(v));

export function toCsv(t: Table) {
  // Leading = + - @ are prefixed to stop spreadsheet formula injection from document-derived text.
  const esc = (s: string) => {
    const safe = /^[=+\-@\t\r]/.test(s) && !/^-?\d+(\.\d+)?$/.test(s) ? `'${s}` : s;
    return /[",\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
  };
  const lines = [t.columns.map((c) => esc(c.label)).join(",")];
  for (const r of t.rows) lines.push(t.columns.map((c) => esc(cell(r[c.key]))).join(","));
  if (t.totals) lines.push(t.columns.map((c, i) => esc(i === 0 ? "Total" : t.totals![c.key] ?? "")).join(","));
  return "﻿" + lines.join("\r\n");
}

export async function toXlsx(t: Table) {
  const ExcelJS = (await import("exceljs")).default;
  const wb = new ExcelJS.Workbook();
  wb.creator = "FinLedger";
  const ws = wb.addWorksheet(t.title.slice(0, 31).replace(/[\\/?*[\]:]/g, " "));
  ws.addRow([t.title]).font = { bold: true, size: 13 };
  if (t.subtitle) ws.addRow([t.subtitle]).font = { color: { argb: "FF64748B" } };
  ws.addRow([]);
  const header = ws.addRow(t.columns.map((c) => c.label));
  header.font = { bold: true };
  header.eachCell((c) => (c.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFEFF3F1" } }));
  for (const r of t.rows) {
    ws.addRow(t.columns.map((c) => (c.money && r[c.key] !== null && r[c.key] !== undefined && r[c.key] !== "" ? Number(D(cell(r[c.key])).toFixed(2)) : cell(r[c.key]))));
  }
  if (t.totals) ws.addRow(t.columns.map((c, i) => (i === 0 ? "Total" : t.totals![c.key] ? Number(t.totals![c.key]) : ""))).font = { bold: true };
  t.columns.forEach((c, i) => {
    const col = ws.getColumn(i + 1);
    col.width = Math.min(48, Math.max(c.label.length + 2, ...t.rows.slice(0, 200).map((r) => cell(r[c.key]).length + 2)));
    if (c.money) col.numFmt = "#,##,##0.00";
  });
  ws.views = [{ state: "frozen", ySplit: t.subtitle ? 4 : 3 }];
  return Buffer.from(await wb.xlsx.writeBuffer());
}

// Standard PDF fonts cannot encode ₹, so amounts are printed as "INR"/plain numbers.
const ascii = (s: string) => s.replace(/₹/g, "Rs.").replace(/[–—]/g, "-").replace(/[•·]/g, "-").replace(/[^\x20-\x7E]/g, "?");
const fmt = (v: string) => {
  const d = D(v || 0);
  const [i, f] = d.abs().toFixed(2).split(".");
  const last3 = i.slice(-3);
  const rest = i.slice(0, -3).replace(/\B(?=(\d{2})+(?!\d))/g, ",");
  return (d.isNegative() ? "-" : "") + (rest ? rest + "," : "") + last3 + "." + f;
};

export async function toPdf(t: Table) {
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  const landscape = t.columns.length > 6;
  const [W, H] = landscape ? [842, 595] : [595, 842];
  const margin = 36;
  const usable = W - margin * 2;
  const size = t.columns.length > 9 ? 6.5 : 8;
  const weights = t.columns.map((c) => (c.money ? 1 : /desc|narration|party|customer|vendor|name/i.test(c.key + c.label) ? 2.2 : 1.1));
  const totalW = weights.reduce((a, b) => a + b, 0);
  const widths = weights.map((w) => (w / totalW) * usable);
  let page: PDFPage = pdf.addPage([W, H]);
  let y = H - margin;
  const text = (p: PDFPage, s: string, x: number, yy: number, f: PDFFont, sz: number, w: number, right = false) => {
    let str = ascii(s);
    while (str.length && f.widthOfTextAtSize(str, sz) > w - 4) str = str.slice(0, -1);
    const tw = f.widthOfTextAtSize(str, sz);
    p.drawText(str, { x: right ? x + w - 2 - tw : x + 2, y: yy, size: sz, font: f, color: rgb(0.12, 0.16, 0.15) });
  };
  const header = () => {
    let x = margin;
    page.drawRectangle({ x: margin, y: y - 4, width: usable, height: size + 8, color: rgb(0.93, 0.95, 0.94) });
    t.columns.forEach((c, i) => { text(page, c.label, x, y, bold, size, widths[i], !!c.money); x += widths[i]; });
    y -= size + 10;
  };
  page.drawText(ascii(t.title), { x: margin, y, size: 14, font: bold });
  y -= 16;
  if (t.subtitle) { page.drawText(ascii(t.subtitle), { x: margin, y, size: 8.5, font, color: rgb(0.4, 0.45, 0.5) }); y -= 14; }
  y -= 6;
  header();
  const rows = [...t.rows, ...(t.totals ? [{ __total: true, ...Object.fromEntries(t.columns.map((c, i) => [c.key, i === 0 ? "Total" : t.totals![c.key] ?? ""])) }] : [])];
  for (const r of rows) {
    if (y < margin + 20) { page = pdf.addPage([W, H]); y = H - margin; header(); }
    let x = margin;
    const f = (r as { __total?: boolean }).__total ? bold : font;
    t.columns.forEach((c, i) => {
      const v = cell((r as Record<string, unknown>)[c.key]);
      text(page, c.money && v !== "" && !(r as { __total?: boolean }).__total ? fmt(v) : c.money && v !== "" && v !== "Total" ? fmt(v) : v, x, y, f, size, widths[i], !!c.money);
      x += widths[i];
    });
    page.drawLine({ start: { x: margin, y: y - 3 }, end: { x: margin + usable, y: y - 3 }, thickness: 0.3, color: rgb(0.88, 0.9, 0.92) });
    y -= size + 6;
  }
  const pages = pdf.getPages();
  pages.forEach((p, i) => p.drawText(`Page ${i + 1} of ${pages.length} - generated ${new Date().toISOString().slice(0, 10)}`, { x: margin, y: 18, size: 7, font, color: rgb(0.55, 0.6, 0.65) }));
  return Buffer.from(await pdf.save());
}

export async function render(t: Table, format: "csv" | "xlsx" | "pdf") {
  const safe = t.title.replace(/[^\w\- ]/g, "").replace(/\s+/g, "_");
  if (format === "csv") return { body: Buffer.from(toCsv(t), "utf8"), type: "text/csv; charset=utf-8", name: `${safe}.csv` };
  if (format === "xlsx") return { body: await toXlsx(t), type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", name: `${safe}.xlsx` };
  return { body: await toPdf(t), type: "application/pdf", name: `${safe}.pdf` };
}

export { ascii, fmt };
