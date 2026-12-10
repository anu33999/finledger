import { D, parseAmount, toMoney } from "@/lib/money";
import { GSTIN_RE, PAN_RE } from "@/lib/tax";
import { parseDate } from "./text";

export interface Field {
  value: string | null;
  confidence: number; // 0..1
}
export interface ExtractedLine {
  name: string;
  hsnSac: string | null;
  quantity: string;
  unit: string | null;
  unitPrice: string;
  discount: string;
  taxPercent: string | null;
  confidence: number;
}
export interface ExtractedInvoice {
  fields: Record<
    | "invoiceNumber" | "invoiceDate" | "dueDate" | "supplierName" | "supplierGstin" | "supplierPan" | "customerName" | "customerGstin" | "customerPan"
    | "currency" | "taxableAmount" | "taxAmount" | "taxPercent" | "totalAmount" | "bankDetails" | "paymentReference" | "poNumber",
    Field
  >;
  lines: ExtractedLine[];
  suggestedType: "sales" | "purchase" | null;
  typeConfidence: number;
  method: string;
  warnings: string[];
}

const F = (value: string | null | undefined, confidence: number): Field => ({ value: value ?? null, confidence: value ? confidence : 0 });
const emptyFields = (): ExtractedInvoice["fields"] => ({
  invoiceNumber: F(null, 0), invoiceDate: F(null, 0), dueDate: F(null, 0), supplierName: F(null, 0), supplierGstin: F(null, 0), supplierPan: F(null, 0),
  customerName: F(null, 0), customerGstin: F(null, 0), customerPan: F(null, 0), currency: F("INR", 0.5), taxableAmount: F(null, 0), taxAmount: F(null, 0),
  taxPercent: F(null, 0), totalAmount: F(null, 0), bankDetails: F(null, 0), paymentReference: F(null, 0), poNumber: F(null, 0),
});

const AMOUNT = /(?:₹|rs\.?|inr)?\s*(-?\d{1,3}(?:,\d{2,3})*(?:\.\d{1,2})?|-?\d+(?:\.\d{1,2})?)/i;

function findAfter(lines: string[], labels: RegExp, valueRe: RegExp, conf = 0.85): Field {
  for (let i = 0; i < lines.length; i++) {
    const m = lines[i].match(labels);
    if (!m) continue;
    const rest = lines[i].slice((m.index ?? 0) + m[0].length);
    const v = rest.match(valueRe) ?? lines[i + 1]?.match(valueRe);
    if (v) return F((v[1] ?? v[0]).trim(), rest.match(valueRe) ? conf : conf - 0.15);
  }
  return F(null, 0);
}

function lastAmountOnLine(lines: string[], labels: RegExp, conf = 0.85): Field {
  for (let i = lines.length - 1; i >= 0; i--) {
    if (!labels.test(lines[i])) continue;
    const nums = [...lines[i].matchAll(new RegExp(AMOUNT.source, "gi"))].map((m) => parseAmount(m[1])).filter((n) => n && n.gt(0));
    if (nums.length) return F(toMoney(nums[nums.length - 1]!), conf);
  }
  return F(null, 0);
}

/** Heuristic text extraction. Only reports what it finds; missing values stay null so the user fills them in. */
export function extractInvoiceFromText(lines: string[], method: string, org: { gstin?: string | null; companyName: string }): ExtractedInvoice {
  const fields = emptyFields();
  const warnings: string[] = [];
  const text = lines.join("\n");

  fields.invoiceNumber = findAfter(lines, /\b(invoice|bill|inv)\s*(no|number|num|#)\.?\s*[:\-]?\s*/i, /([A-Z0-9][A-Z0-9\-\/]{1,30})/i, 0.9);
  if (/^(date|dated)$/i.test(fields.invoiceNumber.value ?? "")) fields.invoiceNumber = F(null, 0);
  const dateRe = /(\d{1,2}[-/.]\d{1,2}[-/.]\d{2,4}|\d{4}-\d{2}-\d{2}|\d{1,2}[ -][A-Za-z]{3,9}[ -,]*\d{2,4})/;
  const inv = findAfter(lines, /\b(invoice\s*date|bill\s*date|date\s*of\s*(invoice|issue)|dated)\s*[:\-]?\s*/i, dateRe, 0.9);
  const anyDate = inv.value ? inv : findAfter(lines, /\bdate\s*[:\-]?\s*/i, dateRe, 0.7);
  fields.invoiceDate = F(parseDate(anyDate.value), anyDate.confidence);
  const due = findAfter(lines, /\b(due\s*date|payment\s*due|due\s*on)\s*[:\-]?\s*/i, dateRe, 0.9);
  fields.dueDate = F(parseDate(due.value), due.confidence);
  fields.poNumber = findAfter(lines, /\b(p\.?o\.?|purchase\s*order)\s*(no|number|#)?\.?\s*[:\-]?\s*/i, /([A-Z0-9][A-Z0-9\-\/]{1,30})/i, 0.8);

  // GSTINs: first one is usually the supplier (header), the one after "bill to" is the customer.
  const gstins = [...text.matchAll(new RegExp(GSTIN_RE.source, "g"))].map((m) => m[0]);
  const billToIdx = lines.findIndex((l) => /\b(bill(ed)?\s*to|buyer|customer|consignee|ship\s*to|recipient)\b/i.test(l));
  const gstinLine = (g: string) => lines.findIndex((l) => l.includes(g));
  const uniq = [...new Set(gstins)];
  if (uniq.length) {
    const after = billToIdx >= 0 ? uniq.filter((g) => gstinLine(g) > billToIdx) : [];
    const before = billToIdx >= 0 ? uniq.filter((g) => gstinLine(g) <= billToIdx) : uniq;
    fields.supplierGstin = F(before[0] ?? (after.length > 1 ? null : null), before[0] ? 0.8 : 0);
    fields.customerGstin = F(after[0] ?? (before[1] ?? null), after[0] ? 0.8 : before[1] ? 0.55 : 0);
  }
  const pans = [...text.matchAll(new RegExp(PAN_RE.source, "g"))].map((m) => m[0]).filter((p) => !uniq.some((g) => g.includes(p)));
  if (pans[0]) fields.supplierPan = F(pans[0], 0.6);
  if (fields.supplierGstin.value && !fields.supplierPan.value) fields.supplierPan = F(fields.supplierGstin.value.slice(2, 12), 0.75);
  if (fields.customerGstin.value) fields.customerPan = F(fields.customerGstin.value.slice(2, 12), 0.75);

  // Names: supplier = first meaningful line; customer = line after "bill to"
  const meaningful = (l: string) => l.trim().length > 2 && !/^(tax\s*)?invoice\b|^original|^duplicate|gstin|^page\b/i.test(l.trim());
  const sup = lines.find(meaningful);
  if (sup) fields.supplierName = F(sup.split(/\s{3,}/)[0].trim(), 0.55);
  if (billToIdx >= 0) {
    const inline = lines[billToIdx].replace(/.*\b(bill(ed)?\s*to|buyer|customer|consignee|recipient)\b\s*[:\-]?\s*/i, "").split(/\s{3,}/)[0].trim();
    const next = lines.slice(billToIdx + 1).find(meaningful);
    const name = inline.length > 2 ? inline : next?.split(/\s{3,}/)[0].trim();
    if (name) fields.customerName = F(name, 0.65);
  }

  fields.totalAmount = lastAmountOnLine(lines, /\b(grand\s*total|total\s*amount|amount\s*payable|invoice\s*total|net\s*payable|total\s*due|balance\s*due)\b/i, 0.9);
  if (!fields.totalAmount.value) fields.totalAmount = lastAmountOnLine(lines, /^\s*total\b/i, 0.65);
  fields.taxableAmount = lastAmountOnLine(lines, /\b(taxable\s*(value|amount)|sub\s*-?total|amount\s*before\s*tax)\b/i, 0.8);
  const igst = lastAmountOnLine(lines, /\bIGST\b/i, 0.8);
  const cgst = lastAmountOnLine(lines, /\bCGST\b/i, 0.8);
  const sgst = lastAmountOnLine(lines, /\b(SGST|UTGST)\b/i, 0.8);
  if (igst.value || cgst.value || sgst.value) {
    fields.taxAmount = F(toMoney(D(igst.value).plus(D(cgst.value)).plus(D(sgst.value))), 0.75);
  } else {
    fields.taxAmount = lastAmountOnLine(lines, /\b(total\s*)?(GST|tax\s*amount|total\s*tax)\b/i, 0.65);
  }
  const pct = text.match(/(?:GST|IGST|tax)\s*@?\s*(\d{1,2}(?:\.\d+)?)\s*%/i);
  if (pct) fields.taxPercent = F(pct[1], 0.7);
  if (fields.totalAmount.value && fields.taxAmount.value && !fields.taxableAmount.value) {
    fields.taxableAmount = F(toMoney(D(fields.totalAmount.value).minus(fields.taxAmount.value)), 0.6);
  }
  if (fields.taxableAmount.value && fields.taxAmount.value && !fields.taxPercent.value && D(fields.taxableAmount.value).gt(0)) {
    fields.taxPercent = F(D(fields.taxAmount.value).div(fields.taxableAmount.value).times(100).toDecimalPlaces(2).toString(), 0.5);
  }
  if (/\b(USD|US\$)\b/.test(text)) fields.currency = F("USD", 0.7);
  else if (/₹|\bINR\b|\bRs\.?\b/i.test(text)) fields.currency = F("INR", 0.85);

  const ifsc = text.match(/\b[A-Z]{4}0[A-Z0-9]{6}\b/);
  const acct = text.match(/\b(?:a\/?c|account)\s*(?:no|number)?\.?\s*[:\-]?\s*(\d{9,18})\b/i);
  if (ifsc || acct) fields.bankDetails = F([acct ? `A/c ${acct[1]}` : null, ifsc ? `IFSC ${ifsc[0]}` : null].filter(Boolean).join(", "), 0.7);
  fields.paymentReference = findAfter(lines, /\b(payment\s*ref(erence)?|UTR)\s*(no)?\.?\s*[:\-]?\s*/i, /([A-Z0-9]{6,30})/i, 0.7);

  // Line items: rows ending in qty, rate, amount where qty × rate ≈ amount
  const items: ExtractedLine[] = [];
  for (const l of lines) {
    if (/\b(total|subtotal|tax|gst|cgst|sgst|igst|balance|amount\s*due)\b/i.test(l)) continue;
    const tokens = [...l.matchAll(/-?\d[\d,]*(?:\.\d+)?/g)].map((m) => ({ raw: m[0], idx: m.index ?? 0 }));
    if (tokens.length < 3) continue;
    const nums = tokens.map((tk) => parseAmount(tk.raw));
    let found: { q: number; r: number; a: number } | null = null;
    for (let a = nums.length - 1; a >= 2 && !found; a--) {
      for (let r = a - 1; r >= 1 && !found; r--) {
        for (let q = r - 1; q >= 0 && !found; q--) {
          const [Q, R, A] = [nums[q], nums[r], nums[a]];
          if (Q && R && A && Q.gt(0) && R.gt(0) && Q.times(R).minus(A).abs().lte(1)) found = { q, r, a };
        }
      }
    }
    if (!found) continue;
    const name = l.slice(0, tokens[0].idx).replace(/^\s*\d+[.)]?\s+/, "").trim() || l.slice(0, tokens[found.q].idx).trim();
    if (!name || name.length < 2) continue;
    const hsn = l.match(/\b(\d{4,8})\b/);
    const pctM = l.match(/(\d{1,2}(?:\.\d+)?)\s*%/);
    items.push({
      name: name.replace(/\s{2,}.*/, "").slice(0, 200),
      hsnSac: hsn && hsn.index! < tokens[found.q].idx ? hsn[1] : null,
      quantity: nums[found.q]!.toString(),
      unit: null,
      unitPrice: nums[found.r]!.toString(),
      discount: "0",
      taxPercent: pctM ? pctM[1] : fields.taxPercent.value,
      confidence: 0.6,
    });
  }

  // Classify against our own identity
  let suggestedType: ExtractedInvoice["suggestedType"] = null;
  let typeConfidence = 0;
  const orgG = org.gstin?.toUpperCase();
  const orgName = org.companyName.toLowerCase();
  if (orgG && fields.supplierGstin.value === orgG) { suggestedType = "sales"; typeConfidence = 0.95; }
  else if (orgG && fields.customerGstin.value === orgG) { suggestedType = "purchase"; typeConfidence = 0.95; }
  else if (orgName && fields.customerName.value?.toLowerCase().includes(orgName)) { suggestedType = "purchase"; typeConfidence = 0.75; }
  else if (orgName && fields.supplierName.value?.toLowerCase().includes(orgName)) { suggestedType = "sales"; typeConfidence = 0.75; }

  if (!fields.invoiceNumber.value) warnings.push("Invoice number not found");
  if (!fields.totalAmount.value) warnings.push("Total amount not found");
  if (!items.length) warnings.push("Line items could not be read; a single line will be created from the totals for you to review");
  if (fields.taxableAmount.value && fields.taxAmount.value && fields.totalAmount.value) {
    const diff = D(fields.taxableAmount.value).plus(fields.taxAmount.value).minus(fields.totalAmount.value).abs();
    if (diff.gt(1)) warnings.push(`Taxable + tax differs from total by ₹${diff.toFixed(2)}`);
  }
  return { fields, lines: items, suggestedType, typeConfidence, method, warnings };
}

// ------------------------------------------------------------------ tabular invoices (CSV / XLSX)
const COLS: Record<string, RegExp> = {
  invoiceNumber: /^(invoice|inv|bill)[\s_]*(no|number|#|id)?$/i,
  invoiceDate: /^(invoice[\s_]*)?date$|^issue[\s_]*date$/i,
  dueDate: /^due[\s_]*date$/i,
  type: /^(type|invoice[\s_]*type)$/i,
  party: /^(customer|vendor|supplier|party|client|buyer|seller)([\s_]*name)?$/i,
  gstin: /^(customer|vendor|supplier|party)?[\s_]*gstin$/i,
  item: /^(item|product|service|description|particulars)([\s_]*name)?$/i,
  hsn: /^(hsn|sac|hsn[\s/_]*sac)([\s_]*code)?$/i,
  qty: /^(qty|quantity)$/i,
  unit: /^(unit|uom)$/i,
  price: /^(rate|price|unit[\s_]*price)$/i,
  discount: /^discount$/i,
  taxPercent: /^(gst|tax|gst[\s_]*rate|tax[\s_]*rate)[\s_]*%?$|^gst[\s_]*%$/i,
  total: /^(total|amount|invoice[\s_]*total|grand[\s_]*total)$/i,
  currency: /^currency$/i,
};

export function extractInvoicesFromTable(rows: string[][], org: { gstin?: string | null; companyName: string }): ExtractedInvoice[] {
  const headerIdx = rows.findIndex((r) => r.filter((c) => Object.values(COLS).some((re) => re.test(c.trim()))).length >= 3);
  if (headerIdx < 0) throw new Error("Could not find a header row. Expected columns like Invoice No, Date, Customer/Vendor, Item, Qty, Rate, GST %.");
  const header = rows[headerIdx].map((h) => h.trim());
  const col: Record<string, number> = {};
  for (const [k, re] of Object.entries(COLS)) col[k] = header.findIndex((h) => re.test(h));
  if (col.invoiceNumber < 0) throw new Error("The file needs an Invoice No column");
  const get = (r: string[], k: string) => (col[k] >= 0 ? (r[col[k]] ?? "").trim() : "");
  const groups = new Map<string, string[][]>();
  for (const r of rows.slice(headerIdx + 1)) {
    const n = get(r, "invoiceNumber");
    if (!n) continue;
    groups.set(n, [...(groups.get(n) ?? []), r]);
  }
  const out: ExtractedInvoice[] = [];
  for (const [num, rs] of groups) {
    const first = rs[0];
    const fields = emptyFields();
    fields.invoiceNumber = F(num, 0.98);
    fields.invoiceDate = F(parseDate(get(first, "invoiceDate")), 0.95);
    fields.dueDate = F(parseDate(get(first, "dueDate")), 0.95);
    const typeRaw = get(first, "type").toLowerCase();
    const type = /sale/.test(typeRaw) ? "sales" : /purch/.test(typeRaw) ? "purchase" : null;
    const party = get(first, "party");
    const gstin = get(first, "gstin").toUpperCase() || null;
    if (type === "sales") { fields.customerName = F(party, 0.95); fields.customerGstin = F(gstin, 0.95); fields.supplierName = F(org.companyName, 0.9); }
    else { fields.supplierName = F(party, 0.95); fields.supplierGstin = F(gstin, 0.95); fields.customerName = F(org.companyName, 0.9); }
    fields.currency = F(get(first, "currency") || "INR", 0.9);
    const lines: ExtractedLine[] = rs
      .filter((r) => get(r, "item") || get(r, "price"))
      .map((r) => ({
        name: get(r, "item") || "Item",
        hsnSac: get(r, "hsn") || null,
        quantity: parseAmount(get(r, "qty"))?.toString() ?? "1",
        unit: get(r, "unit") || null,
        unitPrice: parseAmount(get(r, "price"))?.toString() ?? "0",
        discount: parseAmount(get(r, "discount"))?.toString() ?? "0",
        taxPercent: parseAmount(get(r, "taxPercent").replace("%", ""))?.toString() ?? null,
        confidence: 0.95,
      }));
    const totalCell = parseAmount(get(first, "total"));
    if (totalCell && rs.length === 1) fields.totalAmount = F(toMoney(totalCell), 0.8);
    out.push({ fields, lines, suggestedType: type, typeConfidence: type ? 0.98 : 0, method: "table", warnings: type ? [] : ["Invoice type column missing; confirm sales or purchase"] });
  }
  return out;
}
