import { BANKS, OTHER_BANK } from "@/lib/banks";
import { and, asc, desc, eq, inArray, sql, type SQL } from "drizzle-orm";
import type { Executor } from "@/db/client";
import * as t from "@/db/schema";
import { D, sum, toMoney } from "@/lib/money";
import { bankAccountInput, parseOrThrow } from "@/lib/schemas";
import { normaliseDescription, sha256 } from "@/lib/text";
import { advisoryLock, audit, badRequest, conflict, isUniqueViolation, notFound, notify, requirePerm, type Ctx } from "./core";
import { decrypt, encrypt, hmac } from "./crypto";
import { postJournal } from "./ledger";
import { ALLOWED_STATEMENT_TYPES, sniffFile, storage } from "./storage";
import { pdfLines, readTable } from "./extract/text";
import { ocrEnabled, ocrImages, ocrPdf } from "./extract/ocr";
import { applyMapping, guessMapping, parsePdfStatement, withOccurrences, type ColumnMapping, type ParsedTxn, type StatementParse } from "./extract/statement";
import { autoReconcile } from "./recon";

export const INDIAN_BANKS = [...BANKS.map((b) => b.name), OTHER_BANK];

export async function createBankAccount(ctx: Ctx, raw: unknown) {
  requirePerm(ctx, "bank.write");
  const b = parseOrThrow(bankAccountInput, raw);
  return ctx.db.transaction(async (tx) => {
    const hash = hmac(`${b.ifsc}:${b.accountNumber}`);
    const [{ n }] = await tx.select({ n: sql<number>`count(*)::int` }).from(t.bankAccounts).where(eq(t.bankAccounts.orgId, ctx.orgId));
    const [ledger] = await tx
      .insert(t.ledgerAccounts)
      .values({ orgId: ctx.orgId, code: `11${String(n + 1).padStart(2, "0")}`, name: `Bank — ${b.nickname} (${b.bankName} ••${b.accountNumber.slice(-4)})`, type: "asset" })
      .returning({ id: t.ledgerAccounts.id });
    let row;
    try {
      [row] = await tx
        .insert(t.bankAccounts)
        .values({
          orgId: ctx.orgId,
          bankName: b.bankName,
          holderName: b.holderName,
          nickname: b.nickname,
          accountNumberEnc: encrypt(b.accountNumber),
          accountNumberHash: hash,
          accountLast4: b.accountNumber.slice(-4),
          ifsc: b.ifsc,
          branch: b.branch,
          accountType: b.accountType,
          currency: b.currency,
          openingBalance: toMoney(b.openingBalance),
          openingBalanceDate: b.openingBalanceDate,
          ledgerAccountId: ledger.id,
        })
        .returning();
    } catch (e) {
      if (isUniqueViolation(e)) throw conflict("This bank account has already been added");
      throw e;
    }
    if (!D(b.openingBalance).isZero()) {
      await postJournal(tx, ctx, {
        date: b.openingBalanceDate,
        memo: `Opening balance — ${b.nickname}`,
        sourceType: "bank_opening",
        sourceId: row.id,
        lines: [{ account: `BANK:${row.id}`, debit: b.openingBalance }, { account: "OPENING_EQUITY", credit: b.openingBalance }],
      });
    }
    // Never log the account number
    await audit(tx, ctx, "bank_account.create", "bank_account", row.id, { after: { bankName: b.bankName, nickname: b.nickname, last4: row.accountLast4, ifsc: b.ifsc } });
    return publicBank(row);
  });
}

export const maskAccount = (last4: string) => `•••• ${last4}`;
function publicBank(r: typeof t.bankAccounts.$inferSelect) {
  const { accountNumberEnc: _e, accountNumberHash: _h, ...rest } = r;
  return { ...rest, masked: maskAccount(r.accountLast4) };
}

export async function revealAccountNumber(ctx: Ctx, id: string) {
  requirePerm(ctx, "bank.write");
  const [r] = await ctx.db.select().from(t.bankAccounts).where(and(eq(t.bankAccounts.id, id), eq(t.bankAccounts.orgId, ctx.orgId)));
  if (!r) throw notFound();
  await audit(ctx.db, ctx, "bank_account.reveal", "bank_account", id, {});
  return decrypt(r.accountNumberEnc);
}

export async function listBankAccounts(db: Executor, orgId: string) {
  const accts = await db.select().from(t.bankAccounts).where(and(eq(t.bankAccounts.orgId, orgId), eq(t.bankAccounts.archived, false))).orderBy(asc(t.bankAccounts.createdAt));
  if (!accts.length) return [];
  const stats = await db
    .select({
      id: t.bankTransactions.bankAccountId,
      credits: sql<string>`coalesce(sum(case when ${t.bankTransactions.direction}='credit' then ${t.bankTransactions.amount} end),0)`,
      debits: sql<string>`coalesce(sum(case when ${t.bankTransactions.direction}='debit' then ${t.bankTransactions.amount} end),0)`,
      unreconciled: sql<number>`count(*) filter (where ${t.bankTransactions.reconStatus} in ('unreconciled','partial'))::int`,
      count: sql<number>`count(*)::int`,
      lastDate: sql<string | null>`max(${t.bankTransactions.txnDate})`,
    })
    .from(t.bankTransactions)
    .where(eq(t.bankTransactions.orgId, orgId))
    .groupBy(t.bankTransactions.bankAccountId);
  const lastStmt = await db
    .select({ id: t.bankStatements.bankAccountId, at: sql<string | null>`max(${t.bankStatements.importedAt})` })
    .from(t.bankStatements)
    .where(and(eq(t.bankStatements.orgId, orgId), eq(t.bankStatements.status, "imported")))
    .groupBy(t.bankStatements.bankAccountId);
  return accts.map((a) => {
    const s = stats.find((x) => x.id === a.id);
    const credits = s?.credits ?? "0";
    const debits = s?.debits ?? "0";
    return {
      ...publicBank(a),
      totalCredits: toMoney(credits),
      totalDebits: toMoney(debits),
      balance: toMoney(D(a.openingBalance).plus(credits).minus(debits)),
      unreconciled: s?.unreconciled ?? 0,
      txnCount: s?.count ?? 0,
      lastTxnDate: s?.lastDate ?? null,
      lastStatementAt: lastStmt.find((x) => x.id === a.id)?.at ?? null,
    };
  });
}

// ------------------------------------------------------------------ statements
export type StagedResult =
  | { status: "duplicate"; statementId: string; message: string }
  | { status: "needs_password"; message: string }
  | { status: "needs_mapping"; statementId: string; headerRow: number; header: string[]; sample: string[][]; guess: ColumnMapping | null }
  | { status: "preview"; statementId: string; preview: StatementPreview };

export interface PreviewRow extends ParsedTxn {
  fingerprint: string;
  occurrence: number;
  state: "new" | "duplicate" | "review";
  note?: string;
}
export interface StatementPreview {
  rows: PreviewRow[];
  errors: StatementParse["errors"];
  checks: StatementParse["checks"];
  openingBalance: string | null;
  closingBalance: string | null;
  periodFrom: string | null;
  periodTo: string | null;
  summary: { detected: number; new: number; duplicate: number; review: number; failed: number; credits: string; debits: string };
}

/** Upload → parse → stage. Nothing is imported until importStatement is called on the preview. */
export async function stageStatement(ctx: Ctx, bankAccountId: string, file: { name: string; data: Buffer }, password?: string): Promise<StagedResult> {
  requirePerm(ctx, "bank.write");
  const [acct] = await ctx.db.select().from(t.bankAccounts).where(and(eq(t.bankAccounts.id, bankAccountId), eq(t.bankAccounts.orgId, ctx.orgId)));
  if (!acct) throw notFound("Bank account not found");
  const name = file.name.replace(/[^\w.\- ()]/g, "_").slice(0, 200);
  const { ext } = sniffFile(name, file.data, ALLOWED_STATEMENT_TYPES);
  const hash = sha256(file.data);
  const [already] = await ctx.db
    .select({ id: t.bankStatements.id, failed: t.bankStatements.failedCount, review: t.bankStatements.reviewCount })
    .from(t.bankStatements)
    .where(and(eq(t.bankStatements.bankAccountId, bankAccountId), eq(t.bankStatements.sha256, hash), eq(t.bankStatements.status, "imported")));
  // A file whose earlier import left rows unread may be uploaded again (e.g. after the reader improved);
  // transaction fingerprints still stop anything already imported from being added twice.
  if (already && already.failed === 0) {
    await ctx.db.insert(t.uploadHistory).values({ orgId: ctx.orgId, kind: "statement", fileName: name, sha256: hash, outcome: "duplicate", message: "Statement already imported; no transactions changed", relatedStatementId: already.id, uploadedBy: ctx.userId });
    await notify(ctx.db, ctx.orgId, { kind: "duplicate_upload", severity: "warning", title: `Statement already imported: ${name}`, body: "No transactions were added or changed.", link: "/bank?tab=transactions" });
    return { status: "duplicate", statementId: already.id, message: "This statement was already imported for this account. Existing transactions were left unchanged." };
  }

  let parse: StatementParse | null = null;
  let tableRows: string[][] | null = null;
  if (ext === "pdf") {
    const txt = await pdfLines(file.data, password);
    if (txt.needsPassword) return { status: "needs_password", message: password ? "Incorrect password" : "This PDF is password-protected. Enter the password (used once, never stored)." };
    let src = txt;
    // A scanned statement has no text layer: read the page images with on-device OCR.
    if (txt.method === "none") {
      if (!ocrEnabled()) throw badRequest("This is a scanned PDF with no text in it, and OCR is turned off (OCR_ENGINE=off). Upload the bank's CSV or Excel export instead.");
      src = await ocrPdf(file.data, password);
      if (src.method === "none") throw badRequest("No readable text was found on the scanned pages. Check the scan is clear and upright, or upload the bank's CSV or Excel export.");
    }
    parse = parsePdfStatement(src.lines, src.cells, { ocr: src.method === "ocr" });
    if (!parse.txns.length) throw badRequest(`No transactions were recognised in this ${txt.method === "none" ? "scanned " : ""}PDF. Try the bank's CSV or Excel export.`);
  } else if (ext === "png" || ext === "jpg" || ext === "jpeg") {
    if (!ocrEnabled()) throw badRequest("Photos of statements need OCR, which is turned off (OCR_ENGINE=off).");
    const img = await ocrImages([new Uint8Array(file.data)]);
    parse = parsePdfStatement(img.lines, img.cells, { ocr: true });
    if (!parse.txns.length) throw badRequest("No transactions were recognised in this photo. Take it straight on in good light, or upload the bank's PDF, CSV or Excel statement.");
  } else {
    tableRows = await readTable(file.data, ext);
  }
  const key = await storage().put(ctx.orgId, file.data, ext);
  const [stmt] = await ctx.db
    .insert(t.bankStatements)
    .values({ orgId: ctx.orgId, bankAccountId, fileName: name, sha256: hash, storageKey: key, status: "preview", uploadedBy: ctx.userId, parsed: tableRows ? { tableRows } : null })
    .returning({ id: t.bankStatements.id });

  if (tableRows) {
    const guess = guessMapping(tableRows);
    if (!guess) {
      const headerRow = Math.max(0, tableRows.findIndex((r) => r.filter(Boolean).length >= 3));
      return { status: "needs_mapping", statementId: stmt.id, headerRow, header: tableRows[headerRow] ?? [], sample: tableRows.slice(headerRow + 1, headerRow + 6), guess: null };
    }
    parse = applyMapping(tableRows, guess);
  }
  const preview = await buildPreview(ctx, bankAccountId, parse!);
  await savePreview(ctx, stmt.id, parse!, preview, tableRows);
  return { status: "preview", statementId: stmt.id, preview };
}

export async function remapStatement(ctx: Ctx, statementId: string, mapping: ColumnMapping): Promise<StagedResult> {
  requirePerm(ctx, "bank.write");
  const [s] = await ctx.db.select().from(t.bankStatements).where(and(eq(t.bankStatements.id, statementId), eq(t.bankStatements.orgId, ctx.orgId)));
  if (!s || s.status !== "preview") throw notFound("Staged statement not found");
  const rows = (s.parsed as { tableRows?: string[][] } | null)?.tableRows;
  if (!rows) throw badRequest("Column mapping only applies to CSV/Excel statements");
  const need = (r: string) => mapping.columns.includes(r as never);
  if (!need("date") || !need("description") || !((need("debit") && need("credit")) || need("amount"))) throw badRequest("Map at least Date, Description and either Debit+Credit or Amount");
  const parse = applyMapping(rows, mapping);
  const preview = await buildPreview(ctx, s.bankAccountId, parse);
  await savePreview(ctx, s.id, parse, preview, rows);
  return { status: "preview", statementId: s.id, preview };
}

async function savePreview(ctx: Ctx, id: string, parse: StatementParse, preview: StatementPreview, tableRows: string[][] | null) {
  await ctx.db
    .update(t.bankStatements)
    .set({
      parsed: { tableRows, preview },
      periodFrom: parse.periodFrom,
      periodTo: parse.periodTo,
      openingBalance: parse.openingBalance,
      closingBalance: parse.closingBalance,
      totalCredits: preview.summary.credits,
      totalDebits: preview.summary.debits,
      validation: parse.checks,
      detectedCount: preview.summary.detected,
    })
    .where(eq(t.bankStatements.id, id));
}

async function buildPreview(ctx: Ctx, bankAccountId: string, parse: StatementParse): Promise<StatementPreview> {
  const rows = withOccurrences(parse.txns);
  const fps = [...new Set(rows.map((r) => r.fingerprint))];
  const existing = fps.length
    ? await ctx.db.select({ fp: t.bankTransactions.fingerprint, occ: t.bankTransactions.occurrence }).from(t.bankTransactions).where(and(eq(t.bankTransactions.bankAccountId, bankAccountId), inArray(t.bankTransactions.fingerprint, fps)))
    : [];
  const have = new Set(existing.map((e) => `${e.fp}#${e.occ}`));
  // "review": no bank reference and no running balance, and an existing row has the same date/amount/direction.
  // These may be legitimate repeats or the same transaction with a re-worded narration, so a human decides.
  const dates = [...new Set(rows.map((r) => r.txnDate))];
  const sameDay = dates.length
    ? await ctx.db.select({ d: t.bankTransactions.txnDate, a: t.bankTransactions.amount, dir: t.bankTransactions.direction, desc: t.bankTransactions.descriptionNormalised }).from(t.bankTransactions).where(and(eq(t.bankTransactions.bankAccountId, bankAccountId), inArray(t.bankTransactions.txnDate, dates)))
    : [];
  const out: PreviewRow[] = rows.map((r) => {
    if (have.has(`${r.fingerprint}#${r.occurrence}`)) return { ...r, state: "duplicate", note: "Already imported" };
    if (!r.utr && !r.reference && !r.chequeNumber && !r.runningBalance) {
      const near = sameDay.find((x) => x.d === r.txnDate && D(x.a).eq(r.amount) && x.dir === r.direction && x.desc !== normaliseDescription(r.description));
      if (near) return { ...r, state: "review", note: "Same date, amount and direction as an existing transaction with a different narration" };
    }
    return { ...r, state: "new" };
  });
  return {
    rows: out,
    errors: parse.errors,
    checks: parse.checks,
    openingBalance: parse.openingBalance,
    closingBalance: parse.closingBalance,
    periodFrom: parse.periodFrom,
    periodTo: parse.periodTo,
    summary: {
      detected: out.length + parse.errors.length,
      new: out.filter((r) => r.state === "new").length,
      duplicate: out.filter((r) => r.state === "duplicate").length,
      review: out.filter((r) => r.state === "review").length,
      failed: parse.errors.length,
      credits: toMoney(sum(out.filter((r) => r.direction === "credit").map((r) => r.amount))),
      debits: toMoney(sum(out.filter((r) => r.direction === "debit").map((r) => r.amount))),
    },
  };
}

/** Import a staged statement atomically. Existing transactions are never modified; duplicates are skipped by unique key. */
export async function importStatement(ctx: Ctx, statementId: string, opts: { includeReviewRows?: number[] } = {}) {
  requirePerm(ctx, "bank.write");
  const result = await ctx.db.transaction(async (tx) => {
    const [s] = await tx.select().from(t.bankStatements).where(and(eq(t.bankStatements.id, statementId), eq(t.bankStatements.orgId, ctx.orgId))).for("update");
    if (!s) throw notFound("Statement not found");
    await advisoryLock(tx, `statement-import:${s.bankAccountId}`);
    if (s.status === "imported") return { statement: s, newIds: [] as string[], already: true };
    if (s.status !== "preview") throw conflict(`Statement is ${s.status}`);
    const [dupFile] = await tx.select({ id: t.bankStatements.id }).from(t.bankStatements).where(and(eq(t.bankStatements.bankAccountId, s.bankAccountId), eq(t.bankStatements.sha256, s.sha256), eq(t.bankStatements.status, "imported")));
    if (dupFile) {
      await tx.update(t.bankStatements).set({ status: "discarded" }).where(eq(t.bankStatements.id, s.id));
      return { statement: { ...s, id: dupFile.id }, newIds: [], already: true };
    }
    const preview = (s.parsed as { preview?: StatementPreview } | null)?.preview;
    if (!preview) throw badRequest("Statement has no parsed preview");
    const include = new Set(opts.includeReviewRows ?? []);
    let imported = 0, duplicate = 0, review = 0;
    const newIds: string[] = [];
    for (const r of preview.rows) {
      if (r.state === "review" && !include.has(r.row)) { review++; continue; }
      const ins = await tx
        .insert(t.bankTransactions)
        .values({
          orgId: ctx.orgId,
          bankAccountId: s.bankAccountId,
          statementId: s.id,
          txnDate: r.txnDate,
          valueDate: r.valueDate,
          description: r.description,
          descriptionNormalised: normaliseDescription(r.description),
          reference: r.reference,
          utr: r.utr,
          chequeNumber: r.chequeNumber,
          direction: r.direction,
          amount: r.amount,
          runningBalance: r.runningBalance,
          category: r.category,
          fingerprint: r.fingerprint,
          occurrence: r.occurrence,
        })
        .onConflictDoNothing()
        .returning({ id: t.bankTransactions.id });
      if (ins.length) { imported++; newIds.push(ins[0].id); } else duplicate++;
    }
    const failed = preview.errors.length;
    await tx
      .update(t.bankStatements)
      .set({ status: "imported", importedAt: new Date(), importedCount: imported, duplicateCount: duplicate, reviewCount: review, failedCount: failed, parsed: { preview: { ...preview, rows: [] } } })
      .where(eq(t.bankStatements.id, s.id));
    await tx.insert(t.uploadHistory).values({ orgId: ctx.orgId, kind: "statement", fileName: s.fileName, sha256: s.sha256, outcome: "success", message: `${imported} imported, ${duplicate} duplicates skipped, ${review} held for review, ${failed} failed`, relatedStatementId: s.id, uploadedBy: ctx.userId });
    const bad = (s.validation as StatementParse["checks"] | null)?.filter((c) => !c.ok) ?? [];
    if (bad.length) await notify(tx, ctx.orgId, { kind: "statement_discrepancy", severity: "warning", title: `Balance check failed: ${s.fileName}`, body: bad.map((b) => `${b.label}: ${b.detail}`).join(". "), link: "/bank?tab=transactions" });
    await audit(tx, ctx, "statement.import", "bank_statement", s.id, { after: { imported, duplicate, review, failed } });
    return { statement: s, newIds, already: false, counts: { detected: preview.summary.detected, imported, duplicate, review, failed } };
  });
  let auto = { reconciled: 0, suggested: 0 };
  if (result.newIds.length) auto = await autoReconcile(ctx, result.newIds);
  return { ...result, auto };
}

export async function discardStatement(ctx: Ctx, id: string) {
  requirePerm(ctx, "bank.write");
  await ctx.db.update(t.bankStatements).set({ status: "discarded", parsed: null }).where(and(eq(t.bankStatements.id, id), eq(t.bankStatements.orgId, ctx.orgId), eq(t.bankStatements.status, "preview")));
}

export interface TxnFilters {
  bankAccountId?: string;
  status?: string;
  direction?: "credit" | "debit";
  from?: string;
  to?: string;
  q?: string;
  page?: number;
  pageSize?: number;
}
export async function listTransactions(db: Executor, orgId: string, f: TxnFilters = {}) {
  const conds: SQL[] = [eq(t.bankTransactions.orgId, orgId)];
  if (f.bankAccountId) conds.push(eq(t.bankTransactions.bankAccountId, f.bankAccountId));
  if (f.status === "open") conds.push(inArray(t.bankTransactions.reconStatus, ["unreconciled", "partial"]));
  else if (f.status) conds.push(eq(t.bankTransactions.reconStatus, f.status as "unreconciled"));
  if (f.direction) conds.push(eq(t.bankTransactions.direction, f.direction));
  if (f.from) conds.push(sql`${t.bankTransactions.txnDate} >= ${f.from}`);
  if (f.to) conds.push(sql`${t.bankTransactions.txnDate} <= ${f.to}`);
  if (f.q) {
    const q = `%${f.q}%`;
    conds.push(sql`(${t.bankTransactions.description} ilike ${q} or ${t.bankTransactions.utr} ilike ${q} or ${t.bankTransactions.reference} ilike ${q} or ${t.bankTransactions.amount}::text like ${q.replace(/,/g, "")})`);
  }
  const pageSize = Math.min(f.pageSize ?? 50, 500);
  const page = Math.max(f.page ?? 1, 1);
  const reconciled = sql<string>`(select coalesce(sum(r.amount),0) from reconciliation_records r where r.bank_transaction_id = "bank_transactions"."id" and r.status='active')`;
  const rows = await db
    .select({
      id: t.bankTransactions.id,
      bankAccountId: t.bankTransactions.bankAccountId,
      bankNickname: t.bankAccounts.nickname,
      txnDate: t.bankTransactions.txnDate,
      valueDate: t.bankTransactions.valueDate,
      description: t.bankTransactions.description,
      reference: t.bankTransactions.reference,
      utr: t.bankTransactions.utr,
      chequeNumber: t.bankTransactions.chequeNumber,
      direction: t.bankTransactions.direction,
      amount: t.bankTransactions.amount,
      runningBalance: t.bankTransactions.runningBalance,
      category: t.bankTransactions.category,
      reconStatus: t.bankTransactions.reconStatus,
      reconciled,
    })
    .from(t.bankTransactions)
    .innerJoin(t.bankAccounts, eq(t.bankAccounts.id, t.bankTransactions.bankAccountId))
    .where(and(...conds))
    .orderBy(desc(t.bankTransactions.txnDate), desc(t.bankTransactions.createdAt))
    .limit(pageSize)
    .offset((page - 1) * pageSize);
  const [{ count }] = await db.select({ count: sql<number>`count(*)::int` }).from(t.bankTransactions).where(and(...conds));
  return { rows: rows.map((r) => ({ ...r, reconciled: toMoney(r.reconciled), remaining: toMoney(D(r.amount).minus(r.reconciled)) })), total: count, page, pageSize };
}

export async function listStatements(db: Executor, orgId: string) {
  return db
    .select({ id: t.bankStatements.id, bankAccountId: t.bankStatements.bankAccountId, fileName: t.bankStatements.fileName, status: t.bankStatements.status, periodFrom: t.bankStatements.periodFrom, periodTo: t.bankStatements.periodTo, importedCount: t.bankStatements.importedCount, duplicateCount: t.bankStatements.duplicateCount, reviewCount: t.bankStatements.reviewCount, failedCount: t.bankStatements.failedCount, detectedCount: t.bankStatements.detectedCount, importedAt: t.bankStatements.importedAt, validation: t.bankStatements.validation })
    .from(t.bankStatements)
    .where(and(eq(t.bankStatements.orgId, orgId), eq(t.bankStatements.status, "imported")))
    .orderBy(desc(t.bankStatements.importedAt))
    .limit(50);
}
