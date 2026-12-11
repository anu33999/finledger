import Decimal from "decimal.js";

// All money math goes through decimal.js. Never use JS number arithmetic for amounts.
Decimal.set({ precision: 40, rounding: Decimal.ROUND_HALF_UP });

export { Decimal };
export type Num = Decimal.Value;

export const D = (v: Num | null | undefined) => new Decimal(v === null || v === undefined || v === "" ? 0 : v);
export const round2 = (v: Num) => D(v).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
export const toMoney = (v: Num) => round2(v).toFixed(2);
export const sum = (vals: Num[]) => vals.reduce<Decimal>((a, b) => a.plus(D(b)), D(0));
export const isZero = (v: Num) => round2(v).isZero();
export const max0 = (v: Num) => Decimal.max(D(v), 0);
export const min = (a: Num, b: Num) => Decimal.min(D(a), D(b));

const inr = new Intl.NumberFormat("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const inr0 = new Intl.NumberFormat("en-IN", { maximumFractionDigits: 0 });

/** Display only. Formats a decimal string in Indian grouping. */
export function formatINR(v: Num | null | undefined, opts: { compact?: boolean; symbol?: boolean } = {}) {
  // Display must never throw: half-typed input like "1,500" or "abc" shows as its parsed value or zero.
  let d: Decimal;
  try { d = D(v); } catch { d = parseAmount(v) ?? D(0); }
  const symbol = opts.symbol === false ? "" : "₹";
  const neg = d.isNegative() ? "-" : "";
  const abs = d.abs();
  if (opts.compact) {
    if (abs.gte(1e7)) return `${neg}${symbol}${abs.div(1e7).toFixed(2)} Cr`;
    if (abs.gte(1e5)) return `${neg}${symbol}${abs.div(1e5).toFixed(2)} L`;
    return `${neg}${symbol}${inr0.format(Number(abs.toFixed(0)))}`;
  }
  // Intl on the fixed string avoids float drift for values within 2^53 paise.
  return `${neg}${symbol}${inr.format(Number(abs.toFixed(2)))}`;
}

/** Parse user-typed amounts like "1,23,456.50" or "₹ 4,000". Returns null if not a number. */
export function parseAmount(raw: unknown): Decimal | null {
  if (raw === null || raw === undefined) return null;
  if (typeof raw === "number") return Number.isFinite(raw) ? D(raw) : null;
  let s = String(raw).trim();
  if (!s) return null;
  let neg = false;
  if (/^\(.*\)$/.test(s)) { neg = true; s = s.slice(1, -1); }
  // Trailing Cr/Dr, with or without a space or brackets: "1,000.00Cr", "1,000.00 (Dr)".
  s = s.replace(/\s*\(?(dr|cr)\)?\.?$/i, "");
  s = s.replace(/[₹,\s]|INR|Rs\.?/gi, "");
  if (s.startsWith("+")) s = s.slice(1);
  if (s.startsWith("-")) { neg = !neg; s = s.slice(1); }
  if (s.endsWith("-")) { neg = !neg; s = s.slice(0, -1); } // some banks print "1,000.00-"
  if (!/^\d+(\.\d+)?$/.test(s)) return null;
  const d = D(s);
  return neg ? d.neg() : d;
}

/** For form fields: typed text to a plain decimal string ("1,500." -> "1500"), "0" when empty or not a number. */
export const inputAmount = (raw: string | null | undefined): string => {
  const p = parseAmount(String(raw ?? "").trim().replace(/\.$/, ""));
  return p ? p.toString() : "0";
};
