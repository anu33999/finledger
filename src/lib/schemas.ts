import { z } from "zod";
import { accountNumberError, ifscError } from "./banks";

const dateStr = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use YYYY-MM-DD");
const amount = z.union([z.string(), z.number()]).transform((v) => String(v).replace(/,/g, "").trim()).refine((v) => /^-?\d+(\.\d+)?$/.test(v), "Enter a valid amount");
const optText = z.string().trim().max(2000).optional().nullable().transform((v) => (v ? v : null));

export const partyInput = z.object({
  kind: z.enum(["customer", "vendor", "both"]),
  name: z.string().trim().min(1, "Name is required").max(200),
  companyName: optText,
  billingAddress: z.string().trim().max(1000).default(""),
  shippingAddress: z.string().trim().max(1000).default(""),
  email: z.string().trim().email().optional().nullable().or(z.literal("").transform(() => null)),
  phone: optText,
  gstin: z
    .string()
    .trim()
    .toUpperCase()
    .regex(/^\d{2}[A-Z]{5}\d{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/, "Invalid GSTIN format")
    .optional()
    .nullable()
    .or(z.literal("").transform(() => null)),
  state: z.string().trim().max(100).default(""),
  country: z.string().trim().max(100).default("India"),
});
export type PartyInput = z.input<typeof partyInput>;

export const lineInput = z.object({
  name: z.string().trim().min(1, "Item name is required").max(300),
  description: optText,
  hsnSac: optText,
  quantity: amount,
  unit: optText,
  unitPrice: amount,
  discount: amount.default("0"),
  taxRateId: z.string().uuid("Choose a GST rate"),
});

export const invoiceInput = z.object({
  type: z.enum(["sales", "purchase"]),
  number: z.string().trim().max(60).optional().nullable(), // empty = auto for sales
  partyId: z.string().uuid().optional().nullable(),
  newParty: partyInput.optional().nullable(),
  sellerProfileId: z.string().uuid().optional().nullable(), // sales: which business issues it; empty = main
  issueDate: dateStr,
  dueDate: dateStr,
  poNumber: optText,
  reference: optText,
  currency: z.string().trim().length(3).default("INR"),
  paymentTerms: optText,
  notes: optText,
  terms: optText,
  pricingMode: z.enum(["exclusive", "inclusive"]).default("exclusive"),
  placeOfSupply: z.string().trim().max(100).default(""),
  shippingAddress: optText,
  additionalCharges: amount.default("0"),
  additionalChargesLabel: optText,
  lines: z.array(lineInput).min(1, "Add at least one line item").max(500),
});
export type InvoiceInput = z.input<typeof invoiceInput>;

export const paymentInput = z.object({
  direction: z.enum(["received", "made"]),
  partyId: z.string().uuid(),
  paymentDate: dateStr,
  amount,
  method: z.enum(["bank_transfer", "upi", "cheque", "cash", "card", "other"]),
  bankAccountId: z.string().uuid().optional().nullable(),
  reference: optText,
  notes: optText,
  allocations: z.array(z.object({ invoiceId: z.string().uuid(), amount })).default([]),
});
export type PaymentInput = z.input<typeof paymentInput>;

export const taxRateInput = z.object({
  name: z.string().trim().min(1).max(80),
  percentage: amount.refine((v) => Number(v) >= 0 && Number(v) <= 100, "Between 0 and 100"),
  category: z.enum(["standard", "zero_rated", "exempt", "non_taxable"]),
  description: z.string().trim().max(500).default(""),
  jurisdiction: z.string().trim().max(100).default("India"),
  effectiveFrom: dateStr,
  effectiveTo: dateStr.optional().nullable().or(z.literal("").transform(() => null)),
  active: z.boolean().default(true),
});

export const bankAccountInput = z.object({
  bankName: z.string().trim().min(1).max(120),
  holderName: z.string().trim().min(1).max(200),
  nickname: z.string().trim().min(1).max(80),
  accountNumber: z.string().trim(),
  ifsc: z.string().trim().toUpperCase(),
  branch: z.string().trim().max(200).default(""),
  accountType: z.enum(["current", "savings", "overdraft", "cash_credit", "other"]),
  currency: z.string().trim().length(3).default("INR"),
  openingBalance: amount.default("0"),
  openingBalanceDate: dateStr,
}).superRefine((b, c) => {
  // IFSC must belong to the chosen bank, and the account number must have that bank's length.
  const ifsc = ifscError(b.bankName, b.ifsc);
  if (ifsc) c.addIssue({ code: "custom", path: ["ifsc"], message: ifsc });
  const acct = accountNumberError(b.bankName, b.accountNumber);
  if (acct) c.addIssue({ code: "custom", path: ["accountNumber"], message: acct });
});

export function parseOrThrow<T extends z.ZodTypeAny>(schema: T, data: unknown): z.output<T> {
  const r = schema.safeParse(data);
  if (!r.success) {
    const first = r.error.issues[0];
    const err = new Error(`${first.path.join(".") || "input"}: ${first.message}`) as Error & { status: number; details: unknown };
    err.status = 400;
    err.details = r.error.issues;
    throw err;
  }
  return r.data;
}
