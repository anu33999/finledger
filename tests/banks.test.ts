import { describe, it, expect } from "vitest";
import { accountNumberError, ifscError } from "@/lib/banks";
import { setup } from "./helpers";
import { createBankAccount } from "@/server/bank";

describe("bank account checks", () => {
  it("accepts an IFSC only from the chosen bank", () => {
    expect(ifscError("HDFC Bank", "HDFC0001234")).toBeNull();
    expect(ifscError("HDFC Bank", "ICIC0001234")).toMatch(/start with HDFC0.*ICICI Bank/);
    expect(ifscError("HDFC Bank", "HDFC1001234")).toMatch(/11 characters/);
    expect(ifscError("Other / Custom Bank", "SBIN0001234")).toMatch(/belongs to State Bank of India/);
    expect(ifscError("Some Co-op Bank", "ABCD0001234")).toBeNull();
  });

  it("limits the account number to the bank's lengths", () => {
    expect(accountNumberError("HDFC Bank", "50100123456789")).toBeNull();
    expect(accountNumberError("HDFC Bank", "5010012345678901")).toMatch(/14 digits.*has 16/);
    expect(accountNumberError("ICICI Bank", "12345678901")).toMatch(/12 digits/);
    expect(accountNumberError("SBI", "30012345678")).toBeNull();
    expect(accountNumberError("Some Co-op Bank", "1234567")).toMatch(/9–18/);
  });

  it("the server refuses a mismatched IFSC or wrong length", async () => {
    const { ctx } = await setup();
    const base = { holderName: "K", nickname: "X", accountType: "current", openingBalanceDate: "2026-11-30" };
    await expect(createBankAccount(ctx, { ...base, bankName: "Axis Bank", accountNumber: "917020012345678", ifsc: "HDFC0000456" })).rejects.toThrow(/Axis Bank IFSC codes start with UTIB0/);
    await expect(createBankAccount(ctx, { ...base, bankName: "Axis Bank", accountNumber: "9170200123", ifsc: "UTIB0000456" })).rejects.toThrow(/15 digits/);
  });
});
