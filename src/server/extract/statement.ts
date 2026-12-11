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

/**
 * Column headers as Indian banks print them, e.g.
 *  HDFC   Date | Narration | Chq./Ref.No. | Value Dt | Withdrawal Amt. | Deposit Amt. | Closing Balance
 *  ICICI  S No. | Value Date | Transaction Date | Cheque Number | Transaction Remarks | Withdrawal Amount (INR ) | Deposit Amount (INR ) | Balance (INR )
 *  SBI    Txn Date | Value Date | Description | Ref No./Cheque No. | Debit | Credit | Balance
 *  Axis   Tran Date | CHQNO | PARTICULARS | DR | CR | BAL | SOL
 *  Kotak  Sl. No. | Transaction Date | Value Date | Description | Chq / Ref No. | Amount | Dr / Cr | Balance
 *  BoB    TRAN DATE | VALUE DATE | NARRATION | CHQ.NO. | WITHDRAWAL(DR) | DEPOSIT(CR) | BALANCE(INR)
 *  IndusInd  Date | Particulars | Chq No | Withdrawl | Deposit | Balance
 * Headers are normalised to plain words and matched by keyword, so spelling and punctuation differences don't matter.
 */
export function roleOf(header: string): ColumnRole {
  const raw = header.toLowerCase().replace(/\s+/g, " ").trim();
  if (!raw) return "ignore";
  const n = ` ${raw.replace(/\(.*?\)/g, (m) => (/(dr|cr)/.test(m) ? m.replace(/[()]/g, " ") : " ")).replace(/[^a-z0-9 ]+/g, " ").replace(/\s+/g, " ").trim()} `;
  const has = (re: RegExp) => re.test(n);
  if (has(/^ (s|sl|sr|serial)? ?(no|num|number)? $/) || has(/^ (s no|sl no|sr no|serial no|#) $/) || raw === "#") return "ignore";
  if (has(/ (sol|branch|branch code|tran id|transaction id|init br) /) && !has(/ (date|amount|balance) /)) return "ignore";
  const dr = has(/ (withdrawal|withdrawals|withdrawl|withdrawls|debit|debits|dr|paid out|payments) /);
  const cr = has(/ (deposit|deposits|credit|credits|cr|paid in|receipts) /);
  if (has(/ (balance|bal) /)) return "balance";
  if (has(/ value (date|dt) /)) return "valueDate";
  if (has(/ (date|dt) /) && !has(/ (cheque|chq) /)) return "date";
  if (has(/ (narration|description|particulars|details|remarks|transaction remarks) /)) return "description";
  if (dr && cr) return has(/ (amount|amt) /) ? "amount" : "drcr";
  if (dr) return "debit";
  if (cr) return "credit";
  if (has(/ (chq|cheque|ref|reference|utr|instrument) /)) return "reference";
  if (has(/ (type|txn type|tran type|transaction type) /)) return "drcr";
  if (has(/ (amount|amt|transaction amount) /)) return "amount";
  return "ignore";
}

/** Guess the header row and column roles. Returns null when the format is not recognised confidently. */
export function guessMapping(rows: string[][]): ColumnMapping | null {
  for (let i = 0; i < Math.min(rows.length, 60); i++) {
    const roles = rows[i].map((c) => roleOf(String(c ?? ""))) as ColumnRole[];
    // Only the first column of each role counts (some banks print two date or amount columns).
    const seen = new Set<ColumnRole>();
    let cols = roles.map((r) => (r !== "ignore" && seen.has(r) ? "ignore" : (seen.add(r), r))) as ColumnRole[];
    const has = (r: ColumnRole) => cols.includes(r);
    if (!has("date") && has("valueDate")) cols = cols.map((r) => (r === "valueDate" ? "date" : r));
    if (!has("description")) {
      // Some exports have no narration header; use the widest text column instead.
      continue;
    }
    const sample = rows.slice(i + 1, i + 12);
    // A "Dr/Cr" header holding numbers is really the amount column.
    if (has("drcr") && !has("amount") && !(has("debit") && has("credit"))) {
      const k = cols.indexOf("drcr");
      if (sample.some((r) => parseAmount((r[k] ?? "").replace(/\s*(cr|dr)\.?$/i, "")))) cols[k] = "amount";
    }
    const dateOk = cols.includes("date");
    const money = (cols.includes("debit") && cols.includes("credit")) || cols.includes("amount") || cols.includes("debit") || cols.includes("credit");
    if (!dateOk || !money) continue;
    if (cols.includes("amount") && !cols.includes("drcr") && !(cols.includes("debit") || cols.includes("credit"))) {
      // A single amount column needs Cr/Dr on the amounts, a sign, or a running balance to tell direction.
      const k = cols.indexOf("amount");
      const signed = sample.some((r) => /(cr|dr)\)?\.?\s*$/i.test(r[k] ?? "") || /^[-+]|-$/.test((r[k] ?? "").replace(/₹|rs\.?|inr/gi, "").trim()));
      if (!signed && !cols.includes("balance")) continue;
    }
    return { headerRow: i, columns: cols };
  }
  return null;
}

export function applyMapping(rows: string[][], mapping: ColumnMapping): StatementParse {
  const idx = (r: ColumnRole) => mapping.columns.indexOf(r);
  // A single amount column where withdrawals carry a minus sign (Paytm, many wallets): unsigned amounts are deposits.
  const amountCol = idx("amount");
  const signedColumn = amountCol >= 0 && idx("drcr") < 0 && rows.slice(mapping.headerRow + 1).some((r) => parseAmount(r[amountCol])?.isNegative());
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
    const amtCell = cell("amount");
    if ((idx("debit") >= 0 || idx("credit") >= 0) && !(idx("amount") >= 0 && !cell("debit") && !cell("credit") && amtCell)) {
      if (dr && !dr.isZero() && (!cr || cr.isZero())) { direction = "debit"; amount = dr.abs(); }
      else if (cr && !cr.isZero() && (!dr || dr.isZero())) { direction = "credit"; amount = cr.abs(); }
    } else {
      const a = parseAmount(amtCell);
      const t = cell("drcr").toLowerCase().trim();
      if (a && !a.isZero()) {
        amount = a.abs();
        direction = /^(cr|c|credit|deposit|received|paid in|in)\b/.test(t) ? "credit" : /^(dr|d|debit|withdraw|paid|sent|out)\b/.test(t) ? "debit" : a.isNegative() ? "debit" : null;
        if (!direction && signedColumn) direction = "credit";
        if (!direction && /^\s*\+/.test(amtCell)) direction = "credit";
        if (!direction && /cr\)?\.?$/i.test(amtCell)) direction = "credit";
        if (!direction && /dr\)?\.?$/i.test(amtCell)) direction = "debit";
        // Last resort: the running balance tells which way the money moved.
        if (!direction) {
          const bal = parseAmount(cell("balance"));
          const prev = txns.length ? txns[txns.length - 1].runningBalance : opening;
          if (bal && prev) { const d = bal.minus(prev); if (d.abs().eq(amount)) direction = d.isPositive() ? "credit" : "debit"; }
        }
      }
    }
    if (!direction || !amount) {
      errors.push({ row: i + 1, raw, error: "Could not determine a single debit or credit amount" });
      continue;
    }
    const balRaw = cell("balance");
    const balAbs = parseAmount(balRaw.replace(/\s*\(?(cr|dr)\)?\.?$/i, ""));
    const bal = balAbs ? (/dr\)?\.?$/i.test(balRaw) ? balAbs.abs().neg() : balAbs) : null;
    txns.push(buildTxn(i + 1, date, parseDate(cell("valueDate")), desc, cell("reference"), direction, amount, bal ? bal : null));
  }
  return finish(txns, errors, opening, closing);
}

function lastNumber(r: string[]) {
  for (let i = r.length - 1; i >= 0; i--) { const n = parseAmount(r[i]); if (n) return n; }
  return null;
}

/** Parse a text PDF statement: each transaction starts with a date; trailing numbers are amount and balance. */
export function parsePdfStatement(lines: string[], cells?: { str: string; x: number }[][], opts: { ocr?: boolean } = {}): StatementParse {
  const txns: ParsedTxn[] = [];
  const errors: ParseError[] = [];
  let opening: string | null = null;
  let closing: string | null = null;
  const amountSrc = String.raw`(?<![\w/.\-])-?\d{1,3}(?:,\d{2,3})*\.\d{2}(?:\s*\(?(?:Cr|Dr|CR|DR)\)?\.?)?(?![\w/])|(?<![\w/.\-])-?\d+\.\d{2}(?:\s*\(?(?:Cr|Dr|CR|DR)\)?\.?)?(?![\w/])`;
  const amountTok = new RegExp(amountSrc, "g");
  // A transaction line starts with its date, optionally after a row number (Kotak, ICICI and SBI print "1  01 Nov 2025 …").
  const DATE = String.raw`(\d{1,2}[-/.]\d{1,2}[-/.]\d{2,4}|\d{4}-\d{2}-\d{2}|\d{1,2}[ \-/][A-Za-z]{3,9}[ \-/,]+\d{2,4}|[A-Za-z]{3} \d{1,2},? \d{4})`;
  const dateAtStart = new RegExp(String.raw`^\s*(?:\d{1,5}\s+)?${DATE}(?![\d/])`);
  const dateNext = new RegExp(String.raw`^\s*${DATE}(?![\d/])`);
  const dateAnywhere = new RegExp(String.raw`(?:^|\s)${DATE}(?=\s|$)`);
  // Page headers, footers and the column header repeat on every page; they must not end up in descriptions.
  const noise = /(page\s*\d+(\s*of\s*\d+)?|statement\s+(generated|of account|summary|period)|account\s+(statement|no|number|type|status)|generated on|computer generated|customer id|crn\b|ifsc|micr|branch\b|nominee|^\s*#?\s*(s\.?\s*no\.?|sl\.?\s*no\.?)?\s*(txn|tran|transaction|posting)?\s*date\b|transactions\s*$|^\s*(withdrawal|deposit|balance|narration|particulars|description)\b|continued|\*{3,}|^-+$)/i;
  const firstTxn = lines.findIndex((l) => dateAtStart.test(l) && [...l.matchAll(new RegExp(amountSrc, "g"))].length > 0);
  const preamble = new Set(lines.slice(0, Math.max(0, firstTxn)).map((l) => l.trim()).filter(Boolean));
  const isNoise = (l: string) => !l.trim() || preamble.has(l.trim()) || noise.test(l);
  let prevBalance: Decimal | null = null;
  let current: { row: number; date: string; valueDate: string | null; desc: string; amounts: string[]; xs: (number | null)[]; extra: number; hint: "credit" | "debit" | null } | null = null;
  // Where the Withdrawal / Deposit / Balance headings sit on the page; the header repeats on each page, so this updates.
  let cols: { debit?: number; credit?: number; balance?: number } = {};
  const readHeader = (i: number) => {
    const row = cells?.[i];
    if (!row) return;
    const found: typeof cols = {};
    for (const c of row) {
      const role = roleOf(c.str);
      if ((role === "debit" || role === "credit" || role === "balance") && found[role] === undefined) found[role] = c.x;
    }
    if (found.debit !== undefined && found.credit !== undefined) cols = found;
  };
  // Horizontal position of each amount token on a line, matched to the PDF text pieces.
  const xsFor = (i: number, amounts: string[]) => {
    const row = cells?.[i] ?? [];
    const used = new Set<number>();
    return amounts.map((a) => {
      const k = row.findIndex((c, j) => !used.has(j) && c.str.includes(a.replace(/\s+/g, " ").trim().split(" ")[0]));
      if (k < 0) return null;
      used.add(k);
      return row[k].x;
    });
  };
  /** Which column an amount sits under, by distance to the Withdrawal and Deposit headings. */
  const columnOf = (x: number | null): "credit" | "debit" | null => {
    if (x === null || cols.debit === undefined || cols.credit === undefined) return null;
    const dd = Math.abs(x - cols.debit), dc = Math.abs(x - cols.credit);
    if (cols.balance !== undefined && Math.abs(x - cols.balance) < Math.min(dd, dc)) return null;
    return dd < dc ? "debit" : "credit";
  };
  // The table is over once the bank's summary or code legend starts.
  const tableEnd = /(end of statement|account summary|abbreviations?|legends?\b|glossary|statement summary|summary of|total\s+(debits?|credits?|withdrawals?|deposits?)|important (information|notice)|disclaimer)/i;
  let ended = false;
  let lastTxnLine = -1;

  const flush = () => {
    if (!current) return;
    const c = current;
    current = null;
    const nums = c.amounts;
    if (!nums.length) { errors.push({ row: c.row, raw: c.desc, error: "No amount found" }); return; }
    const parseTok = (s: string) => ({ v: parseAmount(s.replace(/\s*\(?(cr|dr)\)?\.?$/i, ""))!, cr: /cr\)?\.?$/i.test(s), dr: /dr\)?\.?$/i.test(s) });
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
      if (!direction) direction = columnOf(c.xs[toks.length - 2] ?? null);
      if (!direction) direction = c.hint;
    } else {
      amount = toks[0].v.abs();
      direction = toks[0].cr ? "credit" : toks[0].dr ? "debit" : columnOf(c.xs[0] ?? null);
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
    if (cells && /(withdraw|debit|\bdr\b)/i.test(line) && /(deposit|credit|\bcr\b)/i.test(line)) readHeader(i);
    // Opening balance wordings: "Opening Balance", SBI "Balance as on 31 Oct 2025", "Brought Forward", "Balance B/F".
    if (/opening\s*balance/i.test(line) || (!txns.length && !current && /(balance\s+as\s+on|brought\s+forward|balance\s+b\s*\/\s*f|\bb\s*\/\s*f\b)/i.test(line))) {
      const n = [...line.matchAll(amountTok)].map((m) => m[0]);
      if (n.length) { const v = parseAmount(n[n.length - 1].replace(/\s*\(?(cr|dr)\)?\.?$/i, "")); if (v) { opening = toMoney(/dr\)?\.?$/i.test(n[n.length - 1]) ? v.neg() : v); prevBalance = D(opening); } }
      if (!dateAtStart.test(line)) continue;
    }
    if (/closing\s*balance/i.test(line)) {
      const n = [...line.matchAll(amountTok)].map((m) => m[0]);
      if (n.length) { const v = parseAmount(n[n.length - 1].replace(/\s*\(?(cr|dr)\)?\.?$/i, "")); if (v) closing = toMoney(/dr\)?\.?$/i.test(n[n.length - 1]) ? v.neg() : v); }
      continue;
    }
    if (tableEnd.test(line)) { flush(); ended = true; continue; }
    if (ended) {
      // Transactions can follow text that looked like the end (a summary box mid-file, a legend on one page).
      // Pick the table back up at a dated line with amounts on it or on the next two lines.
      const hasAmt = (k: number) => k < lines.length && new RegExp(amountSrc).test(lines[k]);
      if (!(dateAtStart.test(line) && (hasAmt(i) || hasAmt(i + 1) || hasAmt(i + 2)))) continue;
      ended = false;
    }
    const m = i >= firstTxn ? line.match(dateAtStart) : null;
    const restAfterDate = m ? line.slice(m[0].length) : "";
    // A date with nothing after it is the tail of a wrapped narration (e.g. "25-04-2026)"), not a new row.
    if (m && current && !/[A-Za-z]{3,}|\d\.\d{2}/.test(restAfterDate)) { current.desc += " " + line.trim(); continue; }
    if (m) {
      flush();
      const date = parseDate(m[1]);
      if (!date) continue;
      let rest = line.slice(m[0].length);
      const vd = rest.match(dateNext);
      let valueDate: string | null = null;
      if (vd) { valueDate = parseDate(vd[1]); rest = rest.slice(vd[0].length); }
      // HDFC prints the value date after the narration and reference.
      const later = rest.match(dateAnywhere);
      if (later && parseDate(later[1])) { if (!valueDate) valueDate = parseDate(later[1]); rest = rest.replace(later[0], " "); }
      const amounts = [...rest.matchAll(amountTok)].map((x) => x[0]);
      let desc = rest;
      for (const a of amounts) desc = desc.replace(a, " ");
      // With separate Debit and Credit columns, banks print "-" in the empty one: "- 5,000.00 15,000.00" is a credit.
      const tail = rest.replace(new RegExp(amountSrc, "g"), " § ").trim().match(/(?:^|\s)([-§])\s+([-§])\s+§$/);
      const hint = tail ? (tail[1] === "-" && tail[2] === "§" ? "credit" : tail[1] === "§" && tail[2] === "-" ? "debit" : null) : null;
      lastTxnLine = i;
      current = { row: i + 1, date, valueDate, desc: desc.replace(/(^|\s)-(?=\s|$)/g, " ").replace(/\s+/g, " ").trim(), amounts, xs: xsFor(i, amounts), extra: 0, hint };
    } else if (current) {
      if (isNoise(line)) continue;
      // Narrations wrap onto 1–3 lines; anything longer is page text, not part of the transaction.
      if (++current.extra > 3) continue;
      const amounts = [...line.matchAll(amountTok)].map((x) => x[0]);
      if (amounts.length && !current.amounts.length) { current.amounts = amounts; current.xs = xsFor(i, amounts); }
      let desc = line;
      for (const a of amounts) desc = desc.replace(a, " ");
      current.desc += " " + desc.replace(/\s+/g, " ").trim();
    }
  }
  flush();
  const fixed = opts.ocr ? repairFromBalances(txns, opening, closing) : 0;
  const result = finish(txns, errors, opening, closing);
  const total = result.checks.find((c) => c.label.startsWith("Opening + credits"));
  // The bank's own totals ("Turnover", "Total", "Grand total"): two amounts, debits and credits in either order.
  const credits = sum(txns.filter((t) => t.direction === "credit").map((t) => t.amount));
  const debits = sum(txns.filter((t) => t.direction === "debit").map((t) => t.amount));
  const totalsLine = (l: string) => /\b(turnover|grand\s+total|totals?)\b/i.test(l) && [...l.matchAll(new RegExp(amountSrc, "g"))].length >= 2;
  const printed = lines.filter(totalsLine).map((l) => [...l.matchAll(new RegExp(amountSrc, "g"))].map((m) => parseAmount(m[0])?.abs()).filter((v): v is Decimal => !!v));
  const totalsMatch = printed.some((v) => v.some((a) => a.eq(credits)) && v.some((a) => a.eq(debits)));
  if (totalsMatch) {
    result.checks.push({ label: "Matches the statement's own totals", ok: true, detail: `Debits ₹${toMoney(D(debits))} and credits ₹${toMoney(D(credits))}, same as printed by the bank` });
    const last = txns[txns.length - 1];
    const expected = result.openingBalance ? D(result.openingBalance).plus(credits).minus(debits) : null;
    // Every row chains and the bank's totals agree: the printed "closing balance" is some other figure.
    if (total && !total.ok && expected && last?.runningBalance && expected.eq(last.runningBalance)) {
      total.ok = true;
      total.detail = `₹${toMoney(expected)}. The statement also prints ₹${closing} as a closing balance, which doesn't follow from its own transactions and totals (often the balance on a later date, or including holds).`;
      result.closingBalance = toMoney(expected);
    }
  }
  // Totals off while every row chains: rows were missed after the last one read. Show what was left behind.
  if (total && !total.ok && closing && txns.length) {
    const last = txns[txns.length - 1];
    const left = lines.slice(lastTxnLine + 1).filter((l) => new RegExp(amountSrc).test(l) && !/(opening|closing)\s*balance/i.test(l) && !totalsLine(l)).map((l) => l.replace(/\s+/g, " ").trim());
    total.detail += `. The last row read (${last.txnDate}) ends at ₹${last.runningBalance ?? "?"}, so rows after it were probably missed.`;
    if (left.length) result.checks.push({ label: `${left.length} line(s) with amounts after the last row were not read`, ok: false, detail: left.slice(0, 4).map((l) => l.slice(0, 90)).join("  ·  ") });
  }
  if (opts.ocr) result.checks.unshift({ label: "Read by OCR (scanned pages)", ok: fixed === 0, detail: fixed ? `${fixed} amount(s) were misread and corrected from the running balance. Check them before importing.` : "Every amount agrees with the running balance" });
  return result;
}

/**
 * OCR sometimes drops or swaps a digit in an amount while the balance next to it reads fine.
 * When the balance before and after a row both agree, the amount must be the difference between them.
 */
function repairFromBalances(txns: ParsedTxn[], opening: string | null, closing: string | null) {
  let fixed = 0;
  for (let k = 0; k < txns.length; k++) {
    const t = txns[k];
    const prevBal = k === 0 ? opening : txns[k - 1].runningBalance;
    if (!t.runningBalance || !prevBal) continue;
    const delta = D(t.runningBalance).minus(prevBal);
    const expected = t.direction === "credit" ? D(t.amount) : D(t.amount).neg();
    if (delta.eq(expected) || delta.isZero()) continue;
    // The next row (or the closing balance) must follow from this row's balance, or the balance itself is the misread.
    const next = txns[k + 1];
    const nextOk = next?.runningBalance
      ? D(next.runningBalance).minus(t.runningBalance).abs().eq(next.amount)
      : !next && closing ? D(closing).eq(t.runningBalance) : false;
    if (!nextOk) continue;
    t.amount = toMoney(delta.abs());
    t.direction = delta.isPositive() ? "credit" : "debit";
    t.category = categorise(t.description, t.direction);
    fixed++;
  }
  return fixed;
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
