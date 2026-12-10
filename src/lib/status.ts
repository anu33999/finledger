import { D, Decimal, round2, type Num } from "./money";

export type PaymentStatus = "draft" | "pending" | "partially_paid" | "paid" | "cancelled";
export const PAYMENT_STATUS_LABEL: Record<PaymentStatus, string> = {
  draft: "Draft",
  pending: "Pending",
  partially_paid: "Partially Paid",
  paid: "Paid",
  cancelled: "Cancelled",
};

export interface InvoiceStatusInput {
  state: "draft" | "finalised" | "cancelled";
  grandTotal: Num;
  settled: Num; // payments + credit notes applied
  dueDate: string; // yyyy-mm-dd
  disputed?: boolean;
  today?: string;
}

export interface InvoiceStatus {
  payment: PaymentStatus;
  overdue: boolean; // tracked separately: a partially paid invoice can also be overdue
  disputed: boolean;
  outstanding: string;
  daysOverdue: number;
}

export function todayISO(d = new Date()) {
  // Business date in IST
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata" }).format(d);
}

export function daysBetween(a: string, b: string) {
  return Math.round((Date.parse(b + "T00:00:00Z") - Date.parse(a + "T00:00:00Z")) / 86400000);
}

export function invoiceStatus(i: InvoiceStatusInput): InvoiceStatus {
  const total = round2(i.grandTotal);
  const settled = round2(i.settled);
  // Drafts are not yet receivable/payable and cancelled invoices are void: neither has an outstanding balance.
  const outstanding = i.state === "finalised" ? Decimal.max(total.minus(settled), 0) : new Decimal(0);
  const today = i.today ?? todayISO();
  let payment: PaymentStatus;
  if (i.state === "draft") payment = "draft";
  else if (i.state === "cancelled") payment = "cancelled";
  else if (settled.lte(0)) payment = total.isZero() ? "paid" : "pending";
  else if (settled.lt(total)) payment = "partially_paid";
  else payment = "paid";
  const overdue = i.state === "finalised" && outstanding.gt(0) && i.dueDate < today;
  return {
    payment,
    overdue,
    disputed: !!i.disputed && i.state === "finalised",
    outstanding: outstanding.toFixed(2),
    daysOverdue: overdue ? daysBetween(i.dueDate, today) : 0,
  };
}

export const ageingBucket = (daysPastDue: number) =>
  daysPastDue <= 0 ? "Not due" : daysPastDue <= 30 ? "1–30" : daysPastDue <= 60 ? "31–60" : daysPastDue <= 90 ? "61–90" : "90+";
export const AGEING_BUCKETS = ["Not due", "1–30", "31–60", "61–90", "90+"];

export const D0 = D(0);
