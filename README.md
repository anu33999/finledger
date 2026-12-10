# FinLedger

Invoice management and bank reconciliation for Indian businesses. One ledger drives four sections:

- **Accounts**: receivables, payables, cash position, ageing, a double-entry journal and trial balance.
- **Invoices**: create sales and purchase invoices with a live preview, upload existing invoices (PDF, image, CSV, XLSX), record payments, credit notes, revisions and disputes.
- **Bank**: add bank accounts (numbers stored encrypted, shown masked), import statements (CSV, XLSX, PDF including password-protected PDF), and reconcile each line against invoices, payments, charges or transfers.
- **GST**: tax rates with effective dates, CGST/SGST/UTGST/IGST split, output vs input summaries and exportable reports.

Settings, team and roles, period locking, the audit log and notifications sit in the profile menu (top right).

A payment, a reconciliation or a reversal updates the invoice status, the receivable or payable, the ledger and the bank balance in one database transaction. Either all of it is saved or none of it is.

## Requirements

- Node.js 20.9 or newer
- No database server is needed for local use. FinLedger runs an embedded Postgres (PGlite) stored in `./.data/pglite`. Point `DATABASE_URL` at any PostgreSQL 15+ database for staging or production.

## Local setup

```bash
npm install
cp .env.example .env.local
```

Set `APP_SECRET` in `.env.local` (it encrypts bank account numbers and signs document links):

```bash
node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"
```

Start the app:

```bash
npm run dev
```

Open http://localhost:3000 and create an account at `/signup`. The first user of a workspace is its Administrator. Tables are created automatically on first start.

### Demo data

```bash
npm run seed:demo
```

This creates a separate workspace called **Demo Traders Pvt Ltd (sample data)**, marked as a demo (every page shows a banner saying so). Sign in with:

- Email: `demo@finledger.local`
- Password: `demo-ledger-2026`

The demo includes 13 sales invoices, 5 purchase invoices, a credit note, two bank accounts and two imported statements. INV-0009 is the worked example: ₹10,000 taxable at 10% GST = ₹11,000, with a ₹4,000 bank receipt matched to it, leaving ₹7,000 outstanding and the invoice Partially Paid.

Stop the dev server before seeding: the embedded database allows one process at a time. The seed refuses to run twice; delete `./.data/pglite` to start over.

## Environment variables

See [.env.example](.env.example). Summary:

| Variable | Required | Purpose |
|---|---|---|
| `APP_SECRET` | yes | 32+ random bytes (base64). Encrypts bank account numbers, signs document URLs and sessions. Changing it makes stored account numbers unreadable. |
| `DATABASE_URL` | production | PostgreSQL connection string. Empty = embedded PGlite. |
| `PGLITE_DIR` | no | Folder for the embedded database (default `./.data/pglite`). |
| `STORAGE_DRIVER` | no | `local` (default). Other backends: implement `StorageDriver` in `src/server/storage.ts`. |
| `STORAGE_DIR` | no | Where uploaded files are kept with the local driver. Not served publicly; files are fetched through signed, expiring links. |
| `MAX_UPLOAD_MB` | no | Upload size limit per file (default 20). |
| `ANTHROPIC_API_KEY` | no | Turns on AI-assisted extraction for uploads whose text extraction is weak (scanned PDFs, photos). Without it all processing stays on your server. |
| `ANTHROPIC_MODEL` | no | Model used for that extraction. |
| `OCR_ENGINE` | no | `off` (default) or `tesseract` for on-server OCR of images. |

## Scripts

| Command | What it does |
|---|---|
| `npm run dev` | Development server |
| `npm run build` / `npm start` | Production build and server |
| `npm test` | Unit and workflow tests (37 tests: GST engine, rounding, payments, reconciliation, duplicates, period locks) |
| `npm run typecheck` | TypeScript check |
| `npm run db:generate` | Generate a migration after editing `src/db/schema.ts` |
| `npm run db:migrate` | Apply migrations to `DATABASE_URL` |
| `npm run seed:demo` | Load the demo workspace |

## Deploying

Any Node host works. Example with Vercel and Neon:

1. Create a Neon (or other) PostgreSQL database and copy its connection string.
2. Run migrations from your machine: `DATABASE_URL=... npm run db:migrate`.
3. Create the Vercel project and set `DATABASE_URL`, `APP_SECRET`, and optionally `ANTHROPIC_API_KEY`.
4. Uploaded files: Vercel's filesystem is not persistent, so implement a `StorageDriver` for S3, R2 or Vercel Blob before taking real uploads there (see Limitations). On a VM or container with a persistent disk, the local driver is fine.
5. Do not run `seed:demo` against a production database.

For several app instances, replace the in-memory rate limiter in `src/server/auth.ts` with a shared store (Redis, Upstash).

## Roles

| Role | Can do |
|---|---|
| Administrator | Everything, including team management |
| Finance Manager | Everything except managing team members |
| Accountant | Create and finalise invoices, record payments, import statements, reconcile |
| Read-only Auditor | View and export only |

Roles are checked on the server for every API call, not only hidden in the UI.

## How the money rules work

- **Amounts** use decimal arithmetic (decimal.js), never floating point. Stored as `numeric(18,2)`.
- **GST** is calculated per line, rounded half-up to the paisa, then summed. Intra-state supply splits into CGST + SGST (CGST + UTGST for union territories); inter-state supply uses IGST. The seller's state is in Settings; the place of supply defaults to the party's state.
- **GST rates** live in the database (`GST` → Tax rates). The workspace starts with 0%, 10% and 15%. These are configurable values, not the statutory slabs; set the rates you actually charge. A rate used by any invoice cannot have its percentage changed; add a new rate with a new effective date instead.
- **Finalised invoices are locked.** Tax amounts are frozen at finalisation. Corrections go through Revise (keeps the old version and the reason), Credit note, or Cancel (with reason, only when nothing is paid).
- **Payments** never change invoice tax. A payment larger than the outstanding amount is split: the invoice is settled and the rest is kept as unapplied credit for that party, which can be applied to another invoice later.
- **Status** comes from the ledger: Draft, Unpaid, Partially Paid, Paid, Overdue (a flag on unpaid or partially paid invoices past due), Disputed, Cancelled.
- **Double entry**: every finalisation, payment, credit note, bank charge and transfer posts balanced journal lines. Reversals post mirror entries; nothing is deleted.
- **Period locking**: once a period is locked, nothing dated inside it can be created, changed or reversed until an Administrator or Finance Manager unlocks it with a reason.

## Uploading invoices

Each file goes through extraction, then a review screen. Nothing becomes an invoice until a person confirms it.

- Extraction reads the PDF text layer, or spreadsheet rows. Scanned PDFs and photos need `OCR_ENGINE=tesseract` or `ANTHROPIC_API_KEY`; otherwise the review form opens empty for manual entry.
- Every field shows a confidence level. Extracted GST percentages are matched to your configured rates; an unknown rate must be picked by hand.
- The extracted total is compared with the recalculated total and any difference is shown.

Duplicate prevention, checked in this order:

1. Same file (SHA-256) already turned into an invoice: skipped, nothing changed.
2. Same file already waiting for review: returns the pending review instead of a second copy.
3. Same invoice number + type (and vendor, for purchases) with matching details: flagged as a duplicate.
4. Same number but a different date, currency or total: flagged as a conflict with the differences listed. Nothing is overwritten.
5. Confirmation takes a lock on the file hash and re-runs checks 1–4 inside one transaction, so two people confirming the same upload cannot both succeed.
6. Database unique index on invoice number (per workspace for sales, per vendor for purchases).
7. Database unique index on a fingerprint of type, number, party, date, total and currency for every finalised invoice.

## Bank statements and reconciliation

- FinLedger never asks for net-banking credentials. Statements are uploaded files only. A PDF password is used once to open the file and is not stored.
- Columns are detected automatically for common Indian bank formats; if detection is unsure, a mapping screen lets you assign columns.
- Before import, opening and closing balances are checked against the running balance, and rows that fail are listed.
- Re-importing the same statement is refused. Overlapping statements import only new lines (each line has a fingerprint of date, amount, direction, narration and reference, with an occurrence counter for genuine repeats).
- Matching scores each open invoice on invoice number in the narration, party name, amount, reference history and date. Amount alone never produces a match.
- Automatic reconciliation (on by default, Settings → Preferences) applies only when the best match scores 85 or more, is backed by an invoice number or a known reference, and leads the next candidate by at least 15 points. Everything else waits on the Reconciliation tab with suggestions.
- Manual options: match one or more invoices of one party with per-invoice amounts, record an advance, post as bank charges, interest, other income or expense, or as a transfer between your own accounts (the other leg is matched when that statement arrives).
- Unreconcile requires a reason and posts reversing entries. The history stays visible.

## Exports

Invoices, receivables, payables, ledger, bank transactions, reconciliation and six GST reports (sales register, purchase register, rate summary, input credit review, liability summary) are available as CSV, Excel and PDF. GST reports are for internal review and reconciliation. They are **not** GSTR-1 or GSTR-3B filings and are not formatted for upload to the GST portal.

## Project layout

```
src/
  app/(app)/        pages: accounts, invoices, bank, gst, settings, audit
  app/api/          JSON API (see docs/API.md)
  components/       UI by section
  db/               Drizzle schema and database client
  lib/              shared money, tax and status logic (used by server and browser)
  server/           business logic: invoices, payments, ledger, bank import, reconciliation, reports
  server/extract/   invoice and statement parsing, optional AI extraction
scripts/seed-demo.ts
tests/
```

## Limitations

- Default GST rates (0/10/15%) are placeholders to be replaced with the rates your business charges.
- E-invoicing (IRN, QR), e-way bills and GST portal filing are not included.
- Legacy binary `.xls` statements are not read; save as `.xlsx` or CSV.
- PDFs use a standard font, so amounts print as plain numbers labelled INR instead of the ₹ sign.
- OCR of photos is off unless `OCR_ENGINE=tesseract` is set or an Anthropic API key is configured.
- The rate limiter is in memory, per server instance.
- Only local file storage ships; add a driver for object storage before deploying to a host without a persistent disk.
- Single currency per workspace (INR) for ledger totals; invoices carry a currency code but are not converted.
- Email delivery of invoices and reminders is not wired; notifications are in-app.
