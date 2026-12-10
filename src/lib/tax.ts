import { D, Decimal, round2, sum, toMoney, type Num } from "./money";

export type TaxCategory = "standard" | "zero_rated" | "exempt" | "non_taxable";
export type SupplyType = "intra_state" | "intra_ut" | "inter_state" | "export";
export type PricingMode = "exclusive" | "inclusive";

export interface RateSnapshot {
  id: string | null;
  name: string;
  percent: string; // e.g. "10.0000"
  category: TaxCategory;
}

export interface LineInput {
  name: string;
  description?: string | null;
  hsnSac?: string | null;
  quantity: Num;
  unit?: string | null;
  unitPrice: Num;
  discount?: Num; // absolute amount off the line
  rate: RateSnapshot;
}

export interface LineResult {
  gross: string; // qty * price (before discount)
  discount: string;
  taxableAmount: string;
  taxAmount: string;
  cgst: string;
  sgst: string;
  utgst: string;
  igst: string;
  total: string;
}

export interface InvoiceCalcInput {
  lines: LineInput[];
  pricingMode: PricingMode;
  supplyType: SupplyType;
  additionalCharges?: Num;
  rounding?: "line" | "invoice";
  roundOffTotal?: boolean;
  amountPaid?: Num;
}

export interface RateBucket {
  name: string;
  percent: string;
  category: TaxCategory;
  taxableAmount: string;
  cgst: string;
  sgst: string;
  utgst: string;
  igst: string;
  taxAmount: string;
}

export interface InvoiceCalcResult {
  lines: LineResult[];
  subtotal: string;
  discountTotal: string;
  taxableTotal: string;
  taxTotal: string;
  cgstTotal: string;
  sgstTotal: string;
  utgstTotal: string;
  igstTotal: string;
  additionalCharges: string;
  roundOff: string;
  grandTotal: string;
  amountPaid: string;
  outstanding: string;
  byRate: RateBucket[];
}

/** Rates that carry tax. Zero-rated, exempt and non-taxable lines always compute 0 tax. */
export const effectivePercent = (rate: RateSnapshot) => (rate.category === "standard" ? D(rate.percent) : D(0));

/** Split a tax amount into components. Halves are rounded so that the parts always add back to the whole. */
export function splitTax(tax: Decimal, supplyType: SupplyType) {
  const zero = D(0);
  if (supplyType === "inter_state" || supplyType === "export") return { cgst: zero, sgst: zero, utgst: zero, igst: tax };
  const half = round2(tax.div(2));
  const other = tax.minus(half);
  if (supplyType === "intra_ut") return { cgst: half, sgst: zero, utgst: other, igst: zero };
  return { cgst: half, sgst: other, utgst: zero, igst: zero };
}

export function calculateInvoice(input: InvoiceCalcInput): InvoiceCalcResult {
  const rounding = input.rounding ?? "line";
  const lines: LineResult[] = [];
  const raw: { taxable: Decimal; tax: Decimal; rate: RateSnapshot }[] = [];

  for (const l of input.lines) {
    const qty = D(l.quantity);
    const price = D(l.unitPrice);
    if (qty.isNegative() || price.isNegative()) throw new Error(`Line "${l.name}": quantity and price cannot be negative`);
    const gross = round2(qty.times(price));
    const discount = round2(D(l.discount ?? 0));
    if (discount.isNegative() || discount.gt(gross)) throw new Error(`Line "${l.name}": discount must be between 0 and the line amount`);
    const net = gross.minus(discount);
    const pct = effectivePercent(l.rate);
    let taxable: Decimal;
    let tax: Decimal;
    if (input.pricingMode === "inclusive") {
      // net already includes tax: taxable = net / (1 + r)
      taxable = round2(net.div(D(1).plus(pct.div(100))));
      tax = net.minus(taxable);
    } else {
      taxable = net;
      tax = taxable.times(pct).div(100);
      if (rounding === "line") tax = round2(tax);
    }
    raw.push({ taxable, tax, rate: l.rate });
    const taxR = round2(tax);
    const split = splitTax(taxR, input.supplyType);
    lines.push({
      gross: toMoney(gross),
      discount: toMoney(discount),
      taxableAmount: toMoney(taxable),
      taxAmount: toMoney(taxR),
      cgst: toMoney(split.cgst),
      sgst: toMoney(split.sgst),
      utgst: toMoney(split.utgst),
      igst: toMoney(split.igst),
      total: toMoney(taxable.plus(taxR)),
    });
  }

  // Per-rate buckets. With invoice-level rounding, tax is rounded once per rate bucket.
  const bucketMap = new Map<string, { rate: RateSnapshot; taxable: Decimal; tax: Decimal }>();
  for (const r of raw) {
    const key = `${r.rate.category}|${D(r.rate.percent).toFixed(4)}|${r.rate.name}`;
    const b = bucketMap.get(key) ?? { rate: r.rate, taxable: D(0), tax: D(0) };
    b.taxable = b.taxable.plus(r.taxable);
    b.tax = b.tax.plus(r.tax);
    bucketMap.set(key, b);
  }
  const byRate: RateBucket[] = [...bucketMap.values()].map((b) => {
    const tax = round2(b.tax);
    const s = splitTax(tax, input.supplyType);
    return {
      name: b.rate.name,
      percent: D(b.rate.percent).toFixed(4),
      category: b.rate.category,
      taxableAmount: toMoney(b.taxable),
      cgst: toMoney(s.cgst),
      sgst: toMoney(s.sgst),
      utgst: toMoney(s.utgst),
      igst: toMoney(s.igst),
      taxAmount: toMoney(tax),
    };
  });

  const subtotal = sum(lines.map((l) => l.gross));
  const discountTotal = sum(lines.map((l) => l.discount));
  const taxableTotal = sum(byRate.map((b) => b.taxableAmount));
  const taxTotal = sum(byRate.map((b) => b.taxAmount));
  const charges = round2(D(input.additionalCharges ?? 0));
  if (charges.isNegative()) throw new Error("Additional charges cannot be negative");
  const beforeRound = taxableTotal.plus(taxTotal).plus(charges);
  const grand = input.roundOffTotal ? beforeRound.toDecimalPlaces(0, Decimal.ROUND_HALF_UP) : beforeRound;
  const roundOff = grand.minus(beforeRound);
  const paid = round2(D(input.amountPaid ?? 0));

  return {
    lines,
    subtotal: toMoney(subtotal),
    discountTotal: toMoney(discountTotal),
    taxableTotal: toMoney(taxableTotal),
    taxTotal: toMoney(taxTotal),
    cgstTotal: toMoney(sum(byRate.map((b) => b.cgst))),
    sgstTotal: toMoney(sum(byRate.map((b) => b.sgst))),
    utgstTotal: toMoney(sum(byRate.map((b) => b.utgst))),
    igstTotal: toMoney(sum(byRate.map((b) => b.igst))),
    additionalCharges: toMoney(charges),
    roundOff: toMoney(roundOff),
    grandTotal: toMoney(grand),
    amountPaid: toMoney(paid),
    outstanding: toMoney(Decimal.max(grand.minus(paid), 0)),
    byRate,
  };
}

/** Decide CGST+SGST / CGST+UTGST / IGST from the supplier state and place of supply. */
export function supplyTypeFor(opts: { supplierState: string; placeOfSupply: string; placeIsUT?: boolean; country?: string }): SupplyType {
  if (opts.country && opts.country.trim().toLowerCase() !== "india") return "export";
  const a = opts.supplierState.trim().toLowerCase();
  const b = opts.placeOfSupply.trim().toLowerCase();
  if (!a || !b) return "intra_state";
  if (a !== b) return "inter_state";
  return opts.placeIsUT ? "intra_ut" : "intra_state";
}

export const INDIAN_STATES: { name: string; code: string; ut?: boolean }[] = [
  { name: "Andaman and Nicobar Islands", code: "35", ut: true }, { name: "Andhra Pradesh", code: "37" },
  { name: "Arunachal Pradesh", code: "12" }, { name: "Assam", code: "18" }, { name: "Bihar", code: "10" },
  { name: "Chandigarh", code: "04", ut: true }, { name: "Chhattisgarh", code: "22" },
  { name: "Dadra and Nagar Haveli and Daman and Diu", code: "26", ut: true }, { name: "Delhi", code: "07" },
  { name: "Goa", code: "30" }, { name: "Gujarat", code: "24" }, { name: "Haryana", code: "06" },
  { name: "Himachal Pradesh", code: "02" }, { name: "Jammu and Kashmir", code: "01" }, { name: "Jharkhand", code: "20" },
  { name: "Karnataka", code: "29" }, { name: "Kerala", code: "32" }, { name: "Ladakh", code: "38", ut: true },
  { name: "Lakshadweep", code: "31", ut: true }, { name: "Madhya Pradesh", code: "23" }, { name: "Maharashtra", code: "27" },
  { name: "Manipur", code: "14" }, { name: "Meghalaya", code: "17" }, { name: "Mizoram", code: "15" },
  { name: "Nagaland", code: "13" }, { name: "Odisha", code: "21" }, { name: "Puducherry", code: "34" },
  { name: "Punjab", code: "03" }, { name: "Rajasthan", code: "08" }, { name: "Sikkim", code: "11" },
  { name: "Tamil Nadu", code: "33" }, { name: "Telangana", code: "36" }, { name: "Tripura", code: "16" },
  { name: "Uttar Pradesh", code: "09" }, { name: "Uttarakhand", code: "05" }, { name: "West Bengal", code: "19" },
];
// Delhi and Puducherry have legislatures and levy SGST, so they are not marked as UT for GST purposes.
export const isUTForGST = (state: string) => !!INDIAN_STATES.find((s) => s.name.toLowerCase() === state.trim().toLowerCase())?.ut;
export const stateFromGstin = (gstin?: string | null) =>
  gstin && /^\d{2}/.test(gstin) ? INDIAN_STATES.find((s) => s.code === gstin.slice(0, 2))?.name ?? null : null;

export const GSTIN_RE = /\b\d{2}[A-Z]{5}\d{4}[A-Z][1-9A-Z]Z[0-9A-Z]\b/;
export const PAN_RE = /\b[A-Z]{5}\d{4}[A-Z]\b/;
