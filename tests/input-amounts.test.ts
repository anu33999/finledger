import { describe, expect, it } from "vitest";
import { formatINR, inputAmount, parseAmount } from "../src/lib/money";

describe("typed amounts", () => {
  it("formatINR never throws on half-typed or invalid input", () => {
    expect(formatINR("1,500")).toBe("₹1,500.00");
    expect(formatINR("₹ 4,000")).toBe("₹4,000.00");
    expect(formatINR("abc")).toBe("₹0.00");
    expect(formatINR("1500.")).toBe("₹1,500.00");
  });

  it("inputAmount normalises what people type into form fields", () => {
    expect(inputAmount("1,500.")).toBe("1500");
    expect(inputAmount("1,23,456.50")).toBe("123456.5");
    expect(inputAmount("")).toBe("0");
    expect(inputAmount("12abc")).toBe("0");
  });

  it("parseAmount rejects text that is not a number", () => {
    expect(parseAmount("8,000")?.toFixed(2)).toBe("8000.00");
    expect(parseAmount("8,000x")).toBeNull();
  });
});
