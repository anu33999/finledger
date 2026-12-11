/**
 * DEMO DATA — creates a separate, clearly flagged demonstration organisation (organisations.is_demo = true).
 * Every name, GSTIN and account number below is fictitious. Never run this against a production database
 * that holds real business records unless you want a demo workspace next to them.
 *
 *   npm run seed:demo            (stop the dev server first when using the embedded PGlite database)
 *
 * Sign in afterwards with:  demo@finledger.local  /  demo-ledger-2026
 */
import { eq } from "drizzle-orm";
import { getDb } from "@/db/client";
import * as t from "@/db/schema";
import { createUserWithOrg } from "@/server/org";
import { createParty, saveInvoice, recordPayment, setDisputed, cancelInvoice, createCreditNote } from "@/server/invoices";
import { createBankAccount, stageStatement, importStatement } from "@/server/bank";
import type { Ctx } from "@/server/core";
import { D } from "@/lib/money";

const DEMO_EMAIL = "demo@finledger.local";
const DEMO_PASSWORD = "demo-ledger-2026";

const iso = (d: Date) => d.toISOString().slice(0, 10);
const daysAgo = (n: number) => { const d = new Date(); d.setUTCDate(d.getUTCDate() - n); return iso(d); };
const plus = (s: string, n: number) => { const d = new Date(s + "T00:00:00Z"); d.setUTCDate(d.getUTCDate() + n); return iso(d); };

async function main() {
  const db = await getDb();
  const [exists] = await db.select().from(t.users).where(eq(t.users.email, DEMO_EMAIL));
  if (exists) {
    console.log(`Demo user ${DEMO_EMAIL} already exists. Nothing changed.`);
    return;
  }
  const { user, org } = await createUserWithOrg(db, { email: DEMO_EMAIL, name: "Demo Admin", password: DEMO_PASSWORD, companyName: "Araizona Simplesphere", state: "Maharashtra", isDemo: true });
  const ctx: Ctx = { db, orgId: org.id, userId: user.id, role: "admin" };
  await db.update(t.businessProfiles).set({
    address: "Sr. No. 66/2A/2B/1, A Vishal Chugera Enterprises,\nNext to Iqbal Classes, near Kedari Petrol Pump,\nWanwadi, Pune, Maharashtra 411040",
    gstin: "27AAACD1234E1Z5",
    pan: "AAACD1234E",
    bankDetails: "Araizona Simplesphere\nHDFC Bank, Sample Branch\nA/c 50200000001234 · IFSC HDFC0000123",
    paymentInstructions: "Please quote the invoice number in the transfer narration.",
    defaultTerms: "Payment due within the agreed credit period. Interest may apply on late payment.",
  }).where(eq(t.businessProfiles.orgId, org.id));

  const rates = await db.select().from(t.taxRates).where(eq(t.taxRates.orgId, org.id));
  const r = (pct: number) => rates.find((x) => Number(x.percentage) === pct)!.id;

  const cust = {
    studio: await createParty(db, ctx, { kind: "customer", name: "Studio North Media", state: "Telangana", gstin: "36ABCDE1234F1Z5", email: "ap@studionorth.example", billingAddress: "Banjara Hills, Hyderabad" }),
    lumen: await createParty(db, ctx, { kind: "customer", name: "Lumen Retail LLP", state: "Karnataka", gstin: "29LMNOP4321Q1Z8", billingAddress: "Indiranagar, Bengaluru" }),
    orbit: await createParty(db, ctx, { kind: "customer", name: "Orbit Foods", state: "Maharashtra", gstin: "27ORBIT5678R1Z3", billingAddress: "Andheri East, Mumbai" }),
    cedar: await createParty(db, ctx, { kind: "customer", name: "Cedar Clinics", state: "Chandigarh", gstin: "04CEDAR2468S1Z1", billingAddress: "Sector 17, Chandigarh" }),
    asha: await createParty(db, ctx, { kind: "customer", name: "Asha Foundation", state: "Telangana", billingAddress: "Secunderabad" }),
  };
  const vend = {
    vertex: await createParty(db, ctx, { kind: "vendor", name: "Vertex Supplies", state: "Karnataka", gstin: "29PQRSX9876K1Z2" }),
    kiran: await createParty(db, ctx, { kind: "vendor", name: "Kiran Print House", state: "Telangana", gstin: "36KIRAN1357P1Z9" }),
    cloud: await createParty(db, ctx, { kind: "vendor", name: "Nimbus Cloud Services", state: "Delhi", gstin: "07NIMBU8642C1Z4" }),
  };

  const sale = async (partyId: string, issue: string, lines: { name: string; qty: string; price: string; pct: number; hsn?: string }[], term = 15, finalise = true) => {
    const id = await saveInvoice(ctx, { type: "sales", partyId, issueDate: issue, dueDate: plus(issue, term), paymentTerms: `Net ${term}`, lines: lines.map((l) => ({ name: l.name, hsnSac: l.hsn ?? "998361", quantity: l.qty, unitPrice: l.price, taxRateId: r(l.pct) })) }, { finalise });
    const [inv] = await db.select().from(t.invoices).where(eq(t.invoices.id, id));
    return inv;
  };
  const purchase = async (partyId: string, number: string, issue: string, lines: { name: string; qty: string; price: string; pct: number }[], term = 30) => {
    const id = await saveInvoice(ctx, { type: "purchase", number, partyId, issueDate: issue, dueDate: plus(issue, term), lines: lines.map((l) => ({ name: l.name, quantity: l.qty, unitPrice: l.price, taxRateId: r(l.pct) })) }, { finalise: true });
    const [inv] = await db.select().from(t.invoices).where(eq(t.invoices.id, id));
    return inv;
  };

  // Sales across recent months
  const s = [
    await sale(cust.studio.id, daysAgo(170), [{ name: "Brand identity design", qty: "1", price: "45000", pct: 10 }]),
    await sale(cust.lumen.id, daysAgo(150), [{ name: "Social media management (monthly)", qty: "1", price: "22000", pct: 10 }, { name: "Reel production", qty: "4", price: "3000", pct: 10 }]),
    await sale(cust.orbit.id, daysAgo(130), [{ name: "Product photography", qty: "1", price: "38000", pct: 15 }], 30),
    await sale(cust.cedar.id, daysAgo(110), [{ name: "Website development", qty: "1", price: "60000", pct: 10 }], 30),
    await sale(cust.studio.id, daysAgo(95), [{ name: "Campaign video edit", qty: "2", price: "12500", pct: 10 }]),
    await sale(cust.asha.id, daysAgo(80), [{ name: "Annual report design", qty: "1", price: "18000", pct: 0 }], 30),
    await sale(cust.lumen.id, daysAgo(62), [{ name: "Social media management (monthly)", qty: "1", price: "22000", pct: 10 }]),
    await sale(cust.orbit.id, daysAgo(48), [{ name: "Packaging design", qty: "1", price: "27500", pct: 15 }]),
    // The worked example: ₹10,000 at 10% = ₹11,000; ₹4,000 arrives through the bank statement
    await sale(cust.studio.id, daysAgo(35), [{ name: "Consulting retainer", qty: "1", price: "10000", pct: 10 }], 30),
    await sale(cust.cedar.id, daysAgo(28), [{ name: "SEO audit", qty: "1", price: "15000", pct: 10 }]),
    await sale(cust.lumen.id, daysAgo(20), [{ name: "Event photography", qty: "1", price: "32000", pct: 15 }]),
    await sale(cust.studio.id, daysAgo(9), [{ name: "Monthly content calendar", qty: "1", price: "16000", pct: 10 }]),
    await sale(cust.orbit.id, daysAgo(4), [{ name: "Menu card print design", qty: "1", price: "8500", pct: 10 }]),
  ];
  // A draft, a disputed and a cancelled invoice
  await sale(cust.asha.id, daysAgo(1), [{ name: "Donor newsletter (draft)", qty: "2", price: "4500", pct: 0 }], 15, false);
  await setDisputed(ctx, s[7].id, true, "Customer says two packaging variants were not delivered");
  const toCancel = await sale(cust.cedar.id, daysAgo(40), [{ name: "Duplicate entry – brochure", qty: "1", price: "9000", pct: 10 }]);
  await cancelInvoice(ctx, toCancel.id, "Raised twice by mistake");

  const p = [
    await purchase(vend.vertex.id, "VS/2026/0412", daysAgo(140), [{ name: "Studio lights", qty: "2", price: "18500", pct: 15 }]),
    await purchase(vend.kiran.id, "KPH-889", daysAgo(100), [{ name: "Brochure printing", qty: "500", price: "24", pct: 10 }], 15),
    await purchase(vend.cloud.id, "NCS-INV-23017", daysAgo(70), [{ name: "Cloud hosting (quarter)", qty: "1", price: "14400", pct: 15 }]),
    await purchase(vend.vertex.id, "VS/2026/0588", daysAgo(45), [{ name: "Camera lens rental", qty: "6", price: "2500", pct: 15 }]),
    await purchase(vend.kiran.id, "KPH-951", daysAgo(15), [{ name: "Standee printing", qty: "10", price: "1200", pct: 10 }], 15),
  ];

  // Two payments recorded by hand (cash / cheque) before any statement exists
  await recordPayment(ctx, { direction: "received", partyId: cust.asha.id, paymentDate: daysAgo(60), amount: "18000", method: "cash", reference: "Receipt 041", allocations: [{ invoiceId: s[5].id, amount: "18000" }] });
  await createCreditNote(ctx, s[3].id, { amount: "5500", reason: "Discount agreed for delayed launch", issueDate: daysAgo(70) });

  // Bank accounts
  const hdfc = await createBankAccount(ctx, { bankName: "HDFC Bank", holderName: "Araizona Simplesphere", nickname: "HDFC Current", accountNumber: "50200000001234", ifsc: "HDFC0000123", branch: "Sample Branch", accountType: "current", openingBalance: "250000", openingBalanceDate: daysAgo(180) });
  const icici = await createBankAccount(ctx, { bankName: "ICICI Bank", holderName: "Araizona Simplesphere", nickname: "ICICI Savings", accountNumber: "000401234567", ifsc: "ICIC0000004", branch: "Sample Branch", accountType: "savings", openingBalance: "40000", openingBalanceDate: daysAgo(180) });

  // A bank statement CSV in the usual Indian bank layout. Narrations decide how much can be matched automatically.
  type L = { date: string; desc: string; ref: string; dr?: string; cr?: string };
  const n = (i: { number: string | null }) => i.number!;
  const lines: L[] = [
    { date: daysAgo(160), desc: `NEFT CR-HDFC0001-STUDIO NORTH MEDIA-${n(s[0])}`, ref: "N160240001", cr: s[0].grandTotal },
    { date: daysAgo(138), desc: `IMPS-LUMEN RETAIL LLP-${n(s[1])} SOCIAL`, ref: "IMPS4410020", cr: s[1].grandTotal },
    { date: daysAgo(120), desc: `NEFT DR-VERTEX SUPPLIES-VS/2026/0412`, ref: "N120990012", dr: p[0].grandTotal },
    { date: daysAgo(115), desc: "ACCOUNT MAINTENANCE CHARGES INCL GST", ref: "", dr: "590.00" },
    { date: daysAgo(105), desc: `RTGS CR-ORBIT FOODS-${n(s[2])}`, ref: "UTIBR52026010501", cr: s[2].grandTotal },
    { date: daysAgo(90), desc: "UPI/KIRAN PRINT HOUSE/KPH-889", ref: "UPI604411220", dr: p[1].grandTotal },
    { date: daysAgo(85), desc: `NEFT CR-CEDAR CLINICS-PART PAYMENT ${n(s[3])}`, ref: "N085310004", cr: "30000.00" },
    { date: daysAgo(75), desc: "TRF TO OWN AC ICICI SAVINGS", ref: "TRF0075", dr: "25000.00" },
    { date: daysAgo(70), desc: `NEFT CR-STUDIO NORTH MEDIA`, ref: "N070220019", cr: s[4].grandTotal },
    { date: daysAgo(55), desc: "NEFT DR-NIMBUS CLOUD SERVICES NCS-INV-23017", ref: "N055100231", dr: p[2].grandTotal },
    { date: daysAgo(50), desc: `IMPS-LUMEN RETAIL-${n(s[6])}`, ref: "IMPS5512348", cr: s[6].grandTotal },
    { date: daysAgo(30), desc: "INTEREST CREDITED", ref: "", cr: "312.00" },
    { date: daysAgo(25), desc: `NEFT CR-STUDIO NORTH MEDIA-${n(s[8])} PART`, ref: "N025440077", cr: "4000.00" },
    { date: daysAgo(18), desc: "UPI/ASHA FOUNDATION/DONATION DRIVE", ref: "UPI618800451", cr: "7500.00" },
    { date: daysAgo(12), desc: "NEFT CR-LUMEN RETAIL LLP", ref: "N012553301", cr: "20000.00" },
  ];
  let bal = D("250000");
  const csv = ["Date,Narration,Chq./Ref.No.,Withdrawal Amt.,Deposit Amt.,Closing Balance"];
  for (const l of lines.sort((a, b) => a.date.localeCompare(b.date))) {
    bal = bal.plus(l.cr ?? 0).minus(l.dr ?? 0);
    const [y, m, d] = l.date.split("-");
    csv.push([`${d}/${m}/${y}`, `"${l.desc}"`, l.ref, l.dr ?? "", l.cr ?? "", bal.toFixed(2)].join(","));
  }
  const staged = await stageStatement(ctx, hdfc.id, { name: "HDFC_demo_statement.csv", data: Buffer.from(csv.join("\n")) });
  if (staged.status !== "preview") throw new Error(`Demo statement did not parse: ${staged.status}`);
  const imp = await importStatement(ctx, staged.statementId);

  const iciciCsv = ["Value Date,Transaction Date,Description,Debit,Credit,Balance", `${daysAgo(75).split("-").reverse().join("-")},${daysAgo(75).split("-").reverse().join("-")},"BY TRANSFER FROM HDFC CURRENT",,25000.00,65000.00`, `${daysAgo(40).split("-").reverse().join("-")},${daysAgo(40).split("-").reverse().join("-")},"SMS ALERT CHARGES",17.70,,64982.30`].join("\n");
  const st2 = await stageStatement(ctx, icici.id, { name: "ICICI_demo_statement.csv", data: Buffer.from(iciciCsv) });
  if (st2.status === "preview") await importStatement(ctx, st2.statementId);

  console.log("Demo workspace created (is_demo = true).");
  console.log(`  Sign in: ${DEMO_EMAIL} / ${DEMO_PASSWORD}`);
  console.log(`  Statement: ${imp.counts?.imported ?? 0} transactions imported, ${imp.auto.reconciled} auto-reconciled, ${imp.auto.suggested} with suggestions.`);
}

main().then(() => process.exit(0)).catch((e) => { console.error(e); process.exit(1); });
