import { CATEGORY_LABEL } from "@/lib/bank-labels";
import { D, Decimal, parseAmount, sum, toMoney } from "@/lib/money";
import { normaliseDescription, sha256 } from "@/lib/text";
import { parseDate } from "./text";

export type ColumnRole = "date" | "valueDate" | "description" | "reference" | "debit" | "credit" | "amount" | "drcr" | "balance" | "ignore";
export interface ColumnMapping {
  headerRow: number;
  columns: ColumnRole[];
}

export interface ParsedTxn {
  row: number;
  txnDate: string;
  valueDate: string | null;
  description: string;
  reference: string | null;
  utr: string | null;
  chequeNumber: string | null;
  direction: "credit" | "debit";
  amount: string;
  runningBalance: string | null;
  category: string;
}
export interface ParseError {
  row: number;
  raw: string;
  error: string;
}
export interface StatementParse {
  txns: ParsedTxn[];
  errors: ParseError[];
  openingBalance: string | null;
  closingBalance: string | null;
  periodFrom: string | null;
  periodTo: string | null;
  checks: { label: string; ok: boolean; detail: string }[];
}

const ROLE_PATTERNS: [ColumnRole, RegExp][] = [
  ["valueDate", /^value\s*(dt|date)$/i],
  ["date", /^(txn|tran|transaction|posting|post)?\s*(dt|date)$/i],
  ["description", /^(narration|description|particulars|details|transaction\s*(details|remarks|description)|remarks)$/i],
  ["reference", /^(chq|cheque|ref|reference|utr)[\s./]*(no|number|#)?[\s./]*(\/?\s*(ref|chq)\.?\s*(no)?\.?)?$/i],
  ["debit", /^(withdrawal|withdrawals|debit|dr|debit\s*amount|withdrawal\s*amt\.?|withdrawal\s*amount)(\s*\(inr\))?$/i],
  ["credit", /^(deposit|deposits|credit|cr|credit\s*amount|deposit\s*amt\.?|deposit\s*amount)(\s*\(inr\))?$/i],
  ["amount", /^(amount|transaction\s*amount|amt)(\s*\(inr\))?$/i],
  ["drcr", /^(dr\s*\/\s*cr|cr\s*\/\s*dr|type|txn\s*type|debit\s*\/\s*credit)$/i],
  ["balance", /^(balance|closing\s*balance|running\s*balance|available\s*balance)(\s*\(inr\))?$/i],
];

/** Guess the header row and column roles. Returns null when the format is not recognised confidently. */
export function guessMapping(rows: string[][]): ColumnMapping | null {
  for (let i = 0; i < Math.min(rows.length, 40); i++) {
    const roles = rows[i].map((c) => ROLE_PATTERNS.find(([, re]) => re.test(c.trim().replace(/\s+/g, " ")))?.[0] ?? "ignore") as ColumnRole[];
    const has = (r: ColumnRole) => roles.includes(r);
    // Only first match of a role counts
    const seen = new Set<ColumnRole>();
    const uniq = roles.map((r) => (r !== "ignore" && seen.has(r) ? "ignore" : (seen.add(r), r)));
    if (has("date") && has("description") && ((has("debit") && has("credit")) || has("amount"))) {
      if (has("amount") && !has("drcr") && !(has("debit") && has("credit"))) continue; // signed amount without type: ambiguous → manual
      return { headerRow: i, columns: uniq };
    }
  }
  return null;
}

export function applyMapping(rows: string[][], mapping: ColumnMapping): StatementParse {
  const idx = (r: ColumnRole) => mapping.columns.indexOf(r);
  const txns: ParsedTxn[] = [];
  const errors: ParseError[] = [];
  let opening: string | null = null;
  let closing: string | null = null;
  for (let i = mapping.headerRow + 1; i < rows.length; i++) {
    const r = rows[i];
    const cell = (role: ColumnRole) => (idx(role) >= 0 ? (r[idx(role)] ?? "").trim() : "");
    const raw = r.join(" | ");
    const desc = cell("description");
    if (/opening\s*balance/i.test(raw) && !parseDate(cell("date"))) { opening = toMoney(lastNumber(r) ?? 0); continue; }
    if (/closing\s*balance/i.test(raw) && !parseDate(cell("date"))) { closing = toMoney(lastNumber(r) ?? 0); continue; }
    const dateRaw = cell("date");
    if (!dateRaw && !desc) continue;
    const date = parseDate(dateRaw);
    if (!date) {
      // continuation line of a multi-line narration
      if (!dateRaw && desc && txns.length && !cell("debit") && !cell("credit") && !cell("amount")) { txns[txns.length - 1].description += " " + desc; continue; }
      if (r.filter(Boolean).length <= 1 || /total|statement|page|generated/i.test(raw)) continue;
      errors.push({ row: i + 1, raw, error: `Unreadable date "${dateRaw}"` });
      continue;
    }
    let direction: "credit" | "debit" | null = null;
    let amount: Decimal | null = null;
    const dr = parseAmount(cell("debit"));
    const cr = parseAmount(cell("credit"));
    if (idx("debit") >= 0 || idx("credit") >= 0) {
      if (dr && !dr.isZero() && (!cr || cr.isZero())) { direction = "debit"; amount = dr.abs(); }
      else if (cr && !cr.isZero() && (!dr || dr.isZero())) { direction = "credit"; amount = cr.abs(); }
    } else {
      const a = parseAmount(cell("amount"));
      const t = cell("drcr").toLowerCase();
      if (a && !a.isZero()) {
        amount = a.abs();
        direction = /^(cr|c|credit|deposit)/.test(t) ? "credit" : /^(dr|d|debit|withdraw)/.test(t) ? "debit" : a.isNegative() ? "debit" : null;
        if (!direction && /cr\.?$/i.test(cell("amount"))) direction = "credit";
        if (!direction && /dr\.?$/i.test(cell("amount"))) direction = "debit";
      }
    }
    if (!direction || !amount) {
      errors.push({ row: i + 1, raw, error: "Could not determine a single debit or credit amount" });
      continue;
    }
    const bal = parseAmount(cell("balance"));
    txns.push(buildTxn(i + 1, date, parseDate(cell("valueDate")), desc, cell("reference"), direction, amount, bal ? bal : null));
  }
  return finish(txns, errors, opening, closing);
}

function lastNumber(r: string[]) {
  for (let i = r.length - 1; i >= 0; i--) { const n = parseAmount(r[i]); if (n) return n; }
  return null;
}

/** Parse a text PDF statement: each transaction starts with a date; trailing numbers are amount and balance. */
export function parsePdfStatement(lines: string[]): StatementParse {
  const txns: ParsedTxn[] = [];
  const errors: ParseError[] = [];
  let opening: string | null = null;
  let closing: string | null = null;
  const dateAtStart = /^\s*(\d{1,2}[-/.]\d{1,2}[-/.]\d{2,4}|\d{4}-\d{2}-\d{2}|\d{1,2}[ -][A-Za-z]{3}[ -]\d{2,4})\b/;
  const amountTok = /(?<![\w/])-?\d{1,3}(?:,\d{2,3})*\.\d{2}(?:\s*(?:Cr|Dr|CR|DR)\.?)?(?![\w/])|(?<![\w/])-?\d+\.\d{2}(?:\s*(?:Cr|Dr|CR|DR)\.?)?(?![\w/])/g;
  let prevBalance: Decimal | null = null;
  let current: { row: number; date: string; valueDate: string | null; desc: string; amounts: string[] } | null = null;

  const flush = () => {
    if (!current) return;
    const c = current;
    current = null;
    const nums = c.amounts;
    if (!nums.length) { errors.push({ row: c.row, raw: c.desc, error: "No amount found" }); return; }
    const parseTok = (s: string) => ({ v: parseAmount(s.replace(/\s*(cr|dr)\.?$/i, ""))!, cr: /cr\.?$/i.test(s), dr: /dr\.?$/i.test(s) });
    const toks = nums.map(parseTok);
    let balance: Decimal | null = null;
    let amount: Decimal;
    let direction: "credit" | "debit" | null = null;
    if (toks.length >= 2) {
      const b = toks[toks.length - 1];
      balance = b.dr ? b.v.neg() : b.v;
      const a = toks[toks.length - 2];
      amount = a.v.abs();
      if (prevBalance) {
        const delta = balance.minus(prevBalance);
        if (delta.abs().eq(amount)) direction = delta.isPositive() ? "credit" : "debit";
      }
      if (!direction && a.cr) direction = "credit";
      if (!direction && a.dr) direction = "debit";
    } else {
      amount = toks[0].v.abs();
      direction = toks[0].cr ? "credit" : toks[0].dr ? "debit" : null;
    }
    if (!direction) {
      errors.push({ row: c.row, raw: `${c.date} ${c.desc} ${nums.join(" ")}`, error: "Could not tell debit from credit (no running balance to compare). Use CSV/XLSX or column mapping." });
      if (balance) prevBalance = balance;
      return;
    }
    if (balance) prevBalance = balance;
    const refMatch = c.desc.match(/\b(?:chq|cheque|ref)\.?\s*(?:no)?\.?\s*[:\-]?\s*(\d{6,})\b/i);
    txns.push(buildTxn(c.row, c.date, c.valueDate, c.desc.trim(), refMatch?.[1] ?? "", direction, amount, balance));
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (/opening\s*balance/i.test(line)) {
      const n = [...line.matchAll(amountTok)].map((m) => m[0]);
      if (n.length) { const v = parseAmount(n[n.length - 1].replace(/\s*(cr|dr)\.?$/i, "")); if (v) { opening = toMoney(/dr\.?$/i.test(n[n.length - 1]) ? v.neg() : v); prevBalance = D(opening); } }
      if (!dateAtStart.test(line)) continue;
    }
    if (/closing\s*balance/i.test(line)) {
      const n = [...line.matchAll(amountTok)].map((m) => m[0]);
      if (n.length) { const v = parseAmount(n[n.length - 1].replace(/\s*(cr|dr)\.?$/i, "")); if (v) closing = toMoney(/dr\.?$/i.test(n[n.length - 1]) ? v.neg() : v); }
      continue;
    }
    const m = line.match(dateAtStart);
    if (m) {
      flush();
      const date = parseDate(m[1]);
      if (!date) continue;
      let rest = line.slice(m[0].length);
      const vd = rest.match(dateAtStart);
      let valueDate: string | null = null;
      if (vd) { valueDate = parseDate(vd[1]); rest = rest.slice(vd[0].length); }
      const amounts = [...rest.matchAll(amountTok)].map((x) => x[0]);
      let desc = rest;
      for (const a of amounts) desc = desc.replace(a, " ");
      current = { row: i + 1, date, valueDate, desc: desc.replace(/\s+/g, " ").trim(), amounts };
    } else if (current) {
      const amounts = [...line.matchAll(amountTok)].map((x) => x[0]);
      if (amounts.length && !current.amounts.length) current.amounts = amounts;
      let desc = line;
      for (const a of amounts) desc = desc.replace(a, " ");
      if (/page\s*\d+|statement of account|^\s*date\s+/i.test(line)) continue;
      current.desc += " " + desc.replace(/\s+/g, " ").trim();
    }
  }
  flush();
  return finish(txns, errors, opening, closing);
}

function buildTxn(row: number, date: string, valueDate: string | null, description: string, ref: string, direction: "credit" | "debit", amount: Decimal, balance: Decimal | null): ParsedTxn {
  const desc = description.replace(/\s+/g, " ").trim() || "(no description)";
  const utr = extractUtr(desc);
  const cheque = /\b(chq|cheque|clg)\b/i.test(desc) || /^\d{6}$/.test(ref) ? (ref.match(/\d{6,}/)?.[0] ?? desc.match(/\b(\d{6})\b/)?.[1] ?? null) : null;
  return {
    row,
    txnDate: date,
    valueDate,
    description: desc,
    reference: ref || null,
    utr,
    chequeNumber: cheque,
    direction,
    amount: toMoney(amount),
    runningBalance: balance ? toMoney(balance) : null,
    category: categorise(desc, direction),
  };
}

export function extractUtr(desc: string): string | null {
  const d = desc.toUpperCase();
  const patterns = [
    /\bUPI[\/\-: ]+(\d{12})\b/,
    /\b(?:NEFT|RTGS)[\/\-: ]+([A-Z]{4}[A-Z0-9]{8,18})\b/,
    /\bIMPS[\/\-: ]+(?:P2A[\/\-])?(\d{12})\b/,
    /\bUTR\s*(?:NO)?\.?\s*[:\-]?\s*([A-Z0-9]{12,22})\b/,
    /\b([A-Z]{4}[RHN]\d{10,18})\b/, // NEFT/RTGS UTR shape
  ];
  for (const p of patterns) { const m = d.match(p); if (m) return m[1]; }
  return null;
}

export function categorise(desc: string, direction: "credit" | "debit"): string {
  const d = desc.toUpperCase();
  if (/\b(SELF|OWN A\/?C|INTERNAL TRANSFER|SWEEP|TRF TO OWN|FUND TRANSFER TO .*SELF)\b/.test(d)) return "internal_transfer";
  if (/\b(CHARGES?|CHGS|FEE|GST ON|SMS ALERT|AMC|MIN BAL|DEBIT CARD ANNUAL|SERVICE CHARGE)\b/.test(d) && direction === "debit") return "bank_charges";
  if (/\b(INT\.?\s*(PD|PAID|CREDIT)|INTEREST|INT CR|SB INT)\b/.test(d) && direction === "credit") return "interest";
  if (/\b(REFUND|REVERSAL|REV-|RETURNED)\b/.test(d)) return "refund";
  if (/\bRTGS\b/.test(d)) return "rtgs";
  if (/\bNEFT\b/.test(d)) return "neft";
  if (/\bIMPS\b/.test(d)) return "imps";
  if (/\bUPI\b/.test(d)) return "upi";
  if (/\b(CHQ|CHEQUE|CLG|CLEARING)\b/.test(d)) return "cheque";
  if (/\b(CASH DEP|CASH DEPOSIT|BY CASH|CDM)\b/.test(d)) return "cash_deposit";
  if (/\b(ATM|CASH WDL|CASH WITHDRAWAL|ATW|NWD)\b/.test(d)) return "cash_withdrawal";
  return "other";
}


function finish(txns: ParsedTxn[], errors: ParseError[], opening: string | null, closing: string | null): StatementParse {
  const checks: StatementParse["checks"] = [];
  const credits = sum(txns.filter((t) => t.direction === "credit").map((t) => t.amount));
  const debits = sum(txns.filter((t) => t.direction === "debit").map((t) => t.amount));
  // Opening balance can be derived from the first running balance
  if (!opening && txns[0]?.runningBalance) {
    const f = txns[0];
    opening = toMoney(D(f.runningBalance!).minus(f.direction === "credit" ? f.amount : D(f.amount).neg()));
  }
  if (!closing && txns.length && txns[txns.length - 1].runningBalance) closing = txns[txns.length - 1].runningBalance;
  if (opening && closing) {
    const expected = D(opening).plus(credits).minus(debits);
    const ok = expected.eq(closing);
    checks.push({ label: "Opening + credits − debits = closing", ok, detail: ok ? `₹${toMoney(expected)}` : `Expected ₹${toMoney(expected)}, statement shows ₹${closing}` });
  } else {
    checks.push({ label: "Opening/closing balance", ok: true, detail: "Not printed on the statement; balance check skipped" });
  }
  let chainBreaks = 0;
  let prev: Decimal | null = opening ? D(opening) : null;
  for (const t of txns) {
    if (!t.runningBalance) { prev = null; continue; }
    if (prev) {
      const exp = prev.plus(t.direction === "credit" ? t.amount : D(t.amount).neg());
      if (!exp.eq(t.runningBalance)) chainBreaks++;
    }
    prev = D(t.runningBalance);
  }
  if (txns.some((t) => t.runningBalance)) checks.push({ label: "Running balance continuity", ok: chainBreaks === 0, detail: chainBreaks ? `${chainBreaks} row(s) do not follow from the previous balance` : "Every row follows from the previous balance" });
  if (errors.length) checks.push({ label: "Unreadable rows", ok: false, detail: `${errors.length} row(s) could not be parsed` });
  const dates = txns.map((t) => t.txnDate).sort();
  return { txns, errors, openingBalance: opening, closingBalance: closing, periodFrom: dates[0] ?? null, periodTo: dates[dates.length - 1] ?? null, checks };
}

/**
 * Transaction fingerprint. Bank references (UTR/cheque/ref) identify a transaction uniquely.
 * Without one, date + direction + amount + normalised narration + running balance is used, and an occurrence
 * counter keeps genuinely repeated identical rows distinct.
 */
export function txnFingerprint(t: Pick<ParsedTxn, "txnDate" | "direction" | "amount" | "description" | "reference" | "utr" | "runningBalance" | "chequeNumber">) {
  const ref = t.utr || t.reference || t.chequeNumber;
  const base = ref
    ? ["ref", t.txnDate, t.direction, D(t.amount).toFixed(2), ref.toUpperCase()]
    : ["nd", t.txnDate, t.direction, D(t.amount).toFixed(2), normaliseDescription(t.description), t.runningBalance ? D(t.runningBalance).toFixed(2) : ""];
  return sha256(base.join("|"));
}

export function withOccurrences<T extends ParsedTxn>(txns: T[]) {
  const counts = new Map<string, number>();
  return txns.map((t) => {
    const fp = txnFingerprint(t);
    const n = (counts.get(fp) ?? 0) + 1;
    counts.set(fp, n);
    return { ...t, fingerprint: fp, occurrence: n };
  });
}

export { CATEGORY_LABEL };
