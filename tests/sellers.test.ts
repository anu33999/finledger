import { describe, it, expect } from "vitest";
import { setup, line } from "./helpers";
import { saveInvoice, getInvoice } from "@/server/invoices";
import { archiveSeller, createSeller, listSellers } from "@/server/sellers";

const sales = (partyId: string, taxRateId: string, extra: Record<string, unknown> = {}) => ({ type: "sales" as const, partyId, issueDate: "2026-12-01", dueDate: "2026-12-31", lines: [line(taxRateId, "10000")], ...extra });

describe("several business profiles", () => {
  it("numbers and taxes each sales invoice by the business that issues it", async () => {
    // Main business is in Telangana, as is the customer.
    const { ctx, rate, customer } = await setup();
    const mumbai = await createSeller(ctx, { companyName: "Branch Mumbai", state: "Maharashtra", invoicePrefix: "MUM-" });

    const fromMain = await getInvoice(ctx, await saveInvoice(ctx, sales(customer.id, rate("10"))));
    expect(fromMain.invoice.sellerProfileId).toBeNull();
    expect(fromMain.invoice.number).toBe("INV-0001");
    expect(fromMain.invoice.supplyType).toBe("intra_state");

    const fromBranch = await getInvoice(ctx, await saveInvoice(ctx, sales(customer.id, rate("10"), { sellerProfileId: mumbai.id })));
    expect(fromBranch.invoice.sellerProfileId).toBe(mumbai.id);
    expect(fromBranch.invoice.number).toBe("MUM-0001");
    // Maharashtra seller to a Telangana customer is inter-state.
    expect(fromBranch.invoice.supplyType).toBe("inter_state");
    expect(fromBranch.invoice.igstTotal).toBe("1000.00");
  });

  it("refuses a prefix another business already uses, and hides archived businesses from new invoices", async () => {
    const { ctx, rate, customer } = await setup();
    await expect(createSeller(ctx, { companyName: "Clash", invoicePrefix: "inv-" })).rejects.toThrow(/already uses/);
    const b = await createSeller(ctx, { companyName: "Old Branch", invoicePrefix: "OLD-" });
    await archiveSeller(ctx, b.id!);
    expect((await listSellers(ctx.db, ctx.orgId)).map((x) => x.companyName)).not.toContain("Old Branch");
    await expect(saveInvoice(ctx, sales(customer.id, rate("10"), { sellerProfileId: b.id }))).rejects.toThrow(/archived/);
  });
});
