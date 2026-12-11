import type { TextResult } from "./text";

/**
 * On-device OCR for scanned statements and photos (Tesseract, English data bundled with the app).
 * Nothing leaves this server. Turn it off with OCR_ENGINE=off.
 */
export const ocrEnabled = () => (process.env.OCR_ENGINE || "tesseract") !== "off";

const MAX_PAGES = Number(process.env.OCR_MAX_PAGES || 80);

type Word = { text: string; x0: number; x1: number; y0: number; y1: number };

/**
 * Rebuild table rows from word boxes. Tesseract may split one table row across blocks (one per column),
 * so words from the whole page are grouped by their vertical centre instead of using its own lines.
 */
function rowsFromWords(words: Word[]) {
  const ws = words.filter((w) => w.text.trim());
  if (!ws.length) return { lines: [] as string[], cells: [] as { str: string; x: number }[][] };
  const heights = ws.map((w) => w.y1 - w.y0).sort((a, b) => a - b);
  const h = heights[Math.floor(heights.length / 2)] || 10;
  const rows: { y: number; words: Word[] }[] = [];
  for (const w of [...ws].sort((a, b) => (a.y0 + a.y1) / 2 - (b.y0 + b.y1) / 2)) {
    const y = (w.y0 + w.y1) / 2;
    const row = rows.find((r) => Math.abs(r.y - y) < h * 0.6);
    if (row) { row.words.push(w); row.y = (row.y * (row.words.length - 1) + y) / row.words.length; }
    else rows.push({ y, words: [w] });
  }
  rows.sort((a, b) => a.y - b.y);
  const lines: string[] = [];
  const cells: { str: string; x: number }[][] = [];
  for (const r of rows) {
    r.words.sort((a, b) => a.x0 - b.x0);
    // Merge words that sit close together into one cell, so "1,000.00" or "UPI/ACME LTD" stay whole.
    const merged: Word[] = [];
    for (const w of r.words) {
      const last = merged[merged.length - 1];
      if (last && w.x0 - last.x1 < h * 0.9) merged[merged.length - 1] = { ...last, text: `${last.text} ${w.text}`, x1: w.x1 };
      else merged.push({ ...w });
    }
    lines.push(merged.map((m) => m.text).join("   "));
    cells.push(merged.map((m) => ({ str: m.text, x: (m.x0 + m.x1) / 2 })));
  }
  return { lines, cells };
}

/** Recognise text in page images (PNG/JPEG buffers), in reading order with column positions. */
export async function ocrImages(images: Uint8Array[]): Promise<TextResult> {
  const { createWorker, PSM } = await import("tesseract.js");
  const eng = (await import("@tesseract.js-data/eng")).default as { langPath: string; gzip: boolean };
  // Language data comes from the installed package; cacheMethod "none" keeps it from writing files.
  const worker = await createWorker("eng", 1, { langPath: eng.langPath, gzip: eng.gzip, cacheMethod: "none" });
  try {
    await worker.setParameters({ tessedit_pageseg_mode: PSM.SPARSE_TEXT, preserve_interword_spaces: "1" });
    const lines: string[] = [];
    const cells: { str: string; x: number }[][] = [];
    for (const img of images) {
      const { data } = await worker.recognize(Buffer.from(img), {}, { blocks: true });
      const words: Word[] = [];
      for (const b of data.blocks ?? []) for (const p of b.paragraphs) for (const l of p.lines) for (const w of l.words) {
        if (w.confidence < 20) continue;
        words.push({ text: w.text, ...w.bbox });
      }
      const page = rowsFromWords(words);
      lines.push(...page.lines);
      cells.push(...page.cells);
    }
    const text = lines.join("\n");
    return { lines, cells, text, pages: images.length, method: text.trim().length > 20 ? "ocr" : "none" };
  } finally {
    await worker.terminate();
  }
}

/** Render each page of a scanned PDF and OCR it. */
export async function ocrPdf(buf: Buffer, password?: string): Promise<TextResult> {
  const { getDocumentProxy, renderPageAsImage } = await import("unpdf");
  const pdf = await getDocumentProxy(new Uint8Array(buf), password ? { password } : {});
  const pages = Math.min(pdf.numPages, MAX_PAGES);
  const images: Uint8Array[] = [];
  for (let p = 1; p <= pages; p++) {
    // About 200 dpi: sharp enough for small statement fonts without being slow.
    images.push(await renderPageAsImage(pdf, p, { canvasImport: () => import("@napi-rs/canvas"), scale: 2.8 }));
  }
  return ocrImages(images);
}
