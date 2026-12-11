import Papa from "papaparse";

export interface TextResult {
  lines: string[]; // reading-order lines, columns separated by 2+ spaces
  /** Same rows as `lines`, with each text piece's horizontal centre on the page (PDF text only). */
  cells?: { str: string; x: number }[][];
  text: string;
  pages: number;
  method: "pdf-text" | "ocr" | "none";
  needsPassword?: boolean;
}

/** Extract text lines from a PDF, rebuilding rows from glyph positions so table columns stay on one line. */
export async function pdfLines(buf: Buffer, password?: string): Promise<TextResult> {
  const { getDocumentProxy } = await import("unpdf");
  let pdf;
  try {
    pdf = await getDocumentProxy(new Uint8Array(buf), password ? { password } : {});
  } catch (e) {
    const name = (e as { name?: string })?.name ?? "";
    if (name === "PasswordException" || /password/i.test(String((e as Error)?.message))) {
      return { lines: [], text: "", pages: 0, method: "none", needsPassword: true };
    }
    throw new Error("Could not read this PDF. It may be damaged.");
  }
  const lines: string[] = [];
  const cells: { str: string; x: number }[][] = [];
  for (let p = 1; p <= pdf.numPages; p++) {
    const page = await pdf.getPage(p);
    const content = await page.getTextContent();
    type Item = { str: string; transform: number[]; width: number };
    const items = (content.items as Item[]).filter((i) => typeof i.str === "string" && i.str.trim() !== "");
    // group by baseline y (tolerance 2.5pt), then sort by x
    const rows: { y: number; items: Item[] }[] = [];
    for (const it of items) {
      const y = it.transform[5];
      const row = rows.find((r) => Math.abs(r.y - y) < 2.5);
      if (row) row.items.push(it);
      else rows.push({ y, items: [it] });
    }
    rows.sort((a, b) => b.y - a.y);
    for (const r of rows) {
      r.items.sort((a, b) => a.transform[4] - b.transform[4]);
      let line = "";
      let lastEnd = -Infinity;
      for (const it of r.items) {
        const x = it.transform[4];
        const gap = x - lastEnd;
        if (line) line += gap > 12 ? "   " : gap > 1.5 ? " " : "";
        line += it.str;
        lastEnd = x + it.width;
      }
      lines.push(line.replace(/\s+$/, ""));
      cells.push(r.items.map((it) => ({ str: it.str.trim(), x: it.transform[4] + it.width / 2 })));
    }
  }
  const text = lines.join("\n");
  return { lines, cells, text, pages: pdf.numPages, method: text.trim().length > 20 ? "pdf-text" : "none" };
}

/** OCR for photos of documents, on this server. */
export async function ocrImage(buf: Buffer): Promise<TextResult> {
  const { ocrEnabled, ocrImages } = await import("./ocr");
  if (!ocrEnabled()) return { lines: [], text: "", pages: 1, method: "none" };
  return ocrImages([new Uint8Array(buf)]);
}

export async function extractText(buf: Buffer, ext: string, password?: string): Promise<TextResult> {
  if (ext === "pdf") return pdfLines(buf, password);
  if (ext === "png" || ext === "jpg" || ext === "jpeg") return ocrImage(buf);
  throw new Error(`No text extractor for .${ext}`);
}

/** Decode a text export: UTF-8, UTF-16 (with byte-order mark) or Windows-1252. */
export function decodeText(buf: Buffer): string {
  if (buf[0] === 0xff && buf[1] === 0xfe) return buf.subarray(2).toString("utf16le");
  if (buf[0] === 0xfe && buf[1] === 0xff) { const b = Buffer.from(buf.subarray(2)); b.swap16(); return b.toString("utf16le"); }
  const utf8 = buf.toString("utf8").replace(/^\uFEFF/, "");
  // Lots of replacement characters means it wasn't UTF-8 (older exports use Windows-1252).
  return (utf8.match(/\uFFFD/g)?.length ?? 0) > 3 ? buf.toString("latin1") : utf8;
}

function delimited(text: string): string[][] {
  const first = text.split(/\r?\n/).slice(0, 30).join("\n");
  const count = (c: string) => first.split(c).length;
  const delimiter = count("\t") > count(",") && count("\t") > count(";") ? "\t" : count(";") > count(",") * 1.5 ? ";" : count("|") > count(",") * 1.5 ? "|" : ",";
  const res = Papa.parse<string[]>(text, { skipEmptyLines: "greedy", delimiter });
  return res.data.map((r) => r.map((c) => String(c ?? "").trim()));
}

/** Any spreadsheet SheetJS understands (old binary .xls, .ods, unusual .xlsx). Picks the sheet with the most rows. */
async function sheetjsTable(buf: Buffer): Promise<string[][]> {
  const XLSX = await import("xlsx");
  const wb = XLSX.read(buf, { type: "buffer", cellDates: true, dense: true });
  let best: string[][] = [];
  for (const name of wb.SheetNames) {
    const rows = XLSX.utils.sheet_to_json<unknown[]>(wb.Sheets[name], { header: 1, raw: true, defval: "", blankrows: false });
    const grid = rows.map((r) => r.map((v) => (v instanceof Date ? v.toISOString().slice(0, 10) : String(v ?? "").trim())));
    if (grid.filter((r) => r.some(Boolean)).length > best.filter((r) => r.some(Boolean)).length) best = grid;
  }
  return best;
}

/** Read a tabular file (CSV, TSV, XLSX, XLS, ODS, or the HTML/text files many banks label .xls) into a grid of strings. */
export async function readTable(buf: Buffer, ext: string): Promise<string[][]> {
  const isZip = buf[0] === 0x50 && buf[1] === 0x4b;
  const isOle = buf[0] === 0xd0 && buf[1] === 0xcf && buf[2] === 0x11 && buf[3] === 0xe0;
  if (ext === "csv" || ext === "txt" || ext === "tsv") return delimited(decodeText(buf));
  if (ext === "ods" || isOle) return sheetjsTable(buf);
  if (ext === "xlsx" || (ext === "xls" && isZip)) {
    try {
      const ExcelJS = (await import("exceljs")).default;
      const wb = new ExcelJS.Workbook();
      await wb.xlsx.load(buf as unknown as ArrayBuffer);
      const ws = [...wb.worksheets].sort((a, b) => b.actualRowCount - a.actualRowCount)[0];
      if (!ws) return [];
      const out: string[][] = [];
      ws.eachRow({ includeEmpty: false }, (row) => {
        const vals: string[] = [];
        for (let c = 1; c <= ws.columnCount; c++) vals.push(cellText(row.getCell(c).value as unknown));
        out.push(vals);
      });
      return out;
    } catch {
      return sheetjsTable(buf); // strict-OOXML and other files ExcelJS can't open
    }
  }
  if (ext === "xls") {
    const text = decodeText(buf);
    const head = text.slice(0, 4096).toLowerCase();
    if (head.includes("<table") || head.includes("<html") || head.includes("<?xml")) {
      const rows = htmlTable(text);
      return rows.length ? rows : sheetjsTable(buf); // Excel 2003 XML is read by SheetJS
    }
    return delimited(text);
  }
  throw new Error(`Unsupported table format .${ext}`);
}

function cellText(v: unknown): string {
  if (v === null || v === undefined) return "";
  if (v instanceof Date) return v.toISOString().slice(0, 10);
  if (typeof v === "object") {
    const o = v as { text?: string; result?: unknown; richText?: { text: string }[] };
    if (o.richText) return o.richText.map((r) => r.text).join("").trim();
    if (o.result !== undefined) return cellText(o.result);
    if (o.text) return String(o.text).trim();
  }
  return String(v).trim();
}

function htmlTable(html: string): string[][] {
  const rows: string[][] = [];
  const decode = (s: string) => s.replace(/<[^>]+>/g, "").replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").trim();
  for (const tr of html.match(/<tr[\s\S]*?<\/tr>/gi) ?? []) {
    const cells = (tr.match(/<t[dh][^>]*>[\s\S]*?<\/t[dh]>/gi) ?? []).map(decode);
    if (cells.some(Boolean)) rows.push(cells);
  }
  return rows;
}

/** Parse many date formats used on Indian invoices and statements into yyyy-mm-dd. */
export function parseDate(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const s = raw.trim().replace(/,/g, " ").replace(/\s+/g, " ");
  const months: Record<string, number> = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, sept: 9, oct: 10, nov: 11, dec: 12 };
  const fix = (y: number) => (y < 100 ? 2000 + y : y);
  const ok = (y: number, m: number, d: number) => {
    if (m < 1 || m > 12 || d < 1 || d > 31 || y < 1990 || y > 2100) return null;
    const dt = new Date(Date.UTC(y, m - 1, d));
    if (dt.getUTCMonth() !== m - 1) return null;
    return dt.toISOString().slice(0, 10);
  };
  let m = s.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})/);
  if (m) return ok(+m[1], +m[2], +m[3]);
  m = s.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2,4})/);
  if (m) return ok(fix(+m[3]), +m[2], +m[1]); // Indian: dd/mm/yyyy
  m = s.match(/^(\d{1,2})[-/ ]([A-Za-z]{3,9})[-/ ,]*(\d{2,4})/);
  if (m && months[m[2].slice(0, 4).toLowerCase()] !== undefined) return ok(fix(+m[3]), months[m[2].slice(0, 4).toLowerCase()] ?? months[m[2].slice(0, 3).toLowerCase()], +m[1]);
  if (m && months[m[2].slice(0, 3).toLowerCase()]) return ok(fix(+m[3]), months[m[2].slice(0, 3).toLowerCase()], +m[1]);
  m = s.match(/^([A-Za-z]{3,9}) (\d{1,2}) (\d{4})/);
  if (m && months[m[1].slice(0, 3).toLowerCase()]) return ok(+m[3], months[m[1].slice(0, 3).toLowerCase()], +m[2]);
  return null;
}
