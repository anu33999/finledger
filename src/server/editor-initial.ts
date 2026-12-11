import { D } from "@/lib/money";
import type { getInvoice } from "./invoices";

const money = (v: string) => { const d = D(v); return d.decimalPlaces() <= 2 ? d.toFixed(2) : d.toString(); };

/** A saved invoice as the editor's starting values, with stored 4-decimal amounts shown the way people type them. */
export function editorInitial(d: Awaited<ReturnType<typeof getInvoice>>) {
  const i = d.invoice;
  return {
    type: i.type, number: i.number ?? "", partyId: i.partyId, sellerProfileId: i.sellerProfileId ?? "", issueDate: i.issueDate, dueDate: i.dueDate, poNumber: i.poNumber ?? "", reference: i.reference ?? "", paymentTerms: i.paymentTerms ?? "",
    notes: i.notes ?? "", terms: i.terms ?? "", pricingMode: i.pricingMode, placeOfSupply: i.placeOfSupply ?? "",
    additionalCharges: D(i.additionalCharges).isZero() ? "" : money(i.additionalCharges), additionalChargesLabel: i.additionalChargesLabel ?? "",
    lines: d.items.map((l) => ({ key: l.id, name: l.name, description: l.description ?? "", hsnSac: l.hsnSac ?? "", quantity: D(l.quantity).toString(), unit: l.unit ?? "", unitPrice: money(l.unitPrice), discount: D(l.discount).isZero() ? "" : money(l.discount), taxRateId: l.taxRateId ?? "" })),
  };
}
