import crypto from "node:crypto";

export const normaliseInvoiceNumber = (s: string) => s.toUpperCase().replace(/[^A-Z0-9]/g, "").replace(/^0+(?=\d)/, "");
export const normaliseName = (s: string) =>
  s
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/\b(private|pvt|limited|ltd|llp|inc|co|company|the|m\/s|ms)\b\.?/g, " ")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
export const normaliseDescription = (s: string) => s.toUpperCase().replace(/\s+/g, " ").replace(/[^A-Z0-9 /:-]/g, "").trim();
export const sha256 = (buf: Buffer | string) => crypto.createHash("sha256").update(buf).digest("hex");
