import fs from "node:fs/promises";
import path from "node:path";
import crypto from "node:crypto";

/** Storage abstraction. The local driver keeps files outside the public folder; they are only served through signed, authorised routes. */
export interface StorageDriver {
  put(orgId: string, data: Buffer, ext: string): Promise<string>;
  get(key: string): Promise<Buffer>;
}

class LocalDriver implements StorageDriver {
  constructor(private root: string) {}
  async put(orgId: string, data: Buffer, ext: string) {
    const safeExt = ext.replace(/[^a-z0-9]/gi, "").slice(0, 8).toLowerCase();
    const key = `${orgId}/${crypto.randomUUID()}${safeExt ? "." + safeExt : ""}`;
    const full = path.join(this.root, key);
    await fs.mkdir(path.dirname(full), { recursive: true });
    await fs.writeFile(full, data, { mode: 0o600 });
    return key;
  }
  async get(key: string) {
    if (key.includes("..")) throw new Error("bad key");
    return fs.readFile(path.join(this.root, key));
  }
}

let driver: StorageDriver | null = null;
export function storage(): StorageDriver {
  if (driver) return driver;
  const kind = process.env.STORAGE_DRIVER || "local";
  if (kind !== "local") throw new Error(`STORAGE_DRIVER "${kind}" is not implemented. Implement StorageDriver in src/server/storage.ts.`);
  driver = new LocalDriver(path.resolve(/*turbopackIgnore: true*/ process.env.STORAGE_DIR || "./storage"));
  return driver;
}
export function setStorageDriver(d: StorageDriver) {
  driver = d;
}

export const ALLOWED_INVOICE_TYPES: Record<string, string> = {
  pdf: "application/pdf",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  png: "image/png",
  csv: "text/csv",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
};
export const ALLOWED_STATEMENT_TYPES: Record<string, string> = {
  ...ALLOWED_INVOICE_TYPES,
  xls: "application/vnd.ms-excel",
  ods: "application/vnd.oasis.opendocument.spreadsheet",
  txt: "text/plain",
  tsv: "text/tab-separated-values",
};

/** Check extension and magic bytes; never trust the client-supplied MIME type. */
export function sniffFile(name: string, buf: Buffer, allowed: Record<string, string>) {
  const ext = (name.split(".").pop() || "").toLowerCase();
  if (!allowed[ext]) throw new Error(`File type .${ext} is not supported`);
  const maxMb = Number(process.env.MAX_UPLOAD_MB || 20);
  if (buf.length > maxMb * 1024 * 1024) throw new Error(`File is larger than ${maxMb} MB`);
  if (buf.length === 0) throw new Error("File is empty");
  const head = buf.subarray(0, 8);
  const isPdf = head.subarray(0, 5).toString() === "%PDF-";
  const isPng = head.equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
  const isJpg = head[0] === 0xff && head[1] === 0xd8;
  const isZip = head[0] === 0x50 && head[1] === 0x4b;
  const isOle = head.subarray(0, 4).equals(Buffer.from([0xd0, 0xcf, 0x11, 0xe0]));
  // Text files may be UTF-16 (some banks' exports): those contain zero bytes but start with a byte-order mark.
  const isUtf16 = (head[0] === 0xff && head[1] === 0xfe) || (head[0] === 0xfe && head[1] === 0xff);
  const isText = isUtf16 || !buf.subarray(0, 512).includes(0);
  const ok =
    (ext === "pdf" && isPdf) ||
    (ext === "png" && isPng) ||
    ((ext === "jpg" || ext === "jpeg") && isJpg) ||
    (ext === "xlsx" && isZip) ||
    // Banks often send HTML or tab-separated text named .xls.
    (ext === "xls" && (isOle || isZip || isText)) ||
    (ext === "ods" && isZip) ||
    ((ext === "csv" || ext === "txt" || ext === "tsv") && isText);
  if (!ok) throw new Error(`The file content does not match its .${ext} extension`);
  return { ext, mime: allowed[ext] };
}
