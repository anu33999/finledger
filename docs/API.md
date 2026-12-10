# FinLedger API

All endpoints live under `/api`, take and return JSON unless noted, and use the session cookie (`fl_session`) set by `/api/auth/login`. Every request is scoped to the signed-in user's workspace and checked against their role on the server.

- Money is sent and returned as decimal strings (`"11000.00"`), never as floats.
- Dates are `YYYY-MM-DD`.
- Requests whose `Origin` header names another host are rejected (403).
- Errors return `{ "error": "message", "code": "conflict" | "forbidden" | "not_found" | "rate_limited" | ..., "details"?: ... }` with a 4xx status. A 500 means nothing was saved.
- A 409 means the request clashed with existing data (duplicate invoice, period locked, already reconciled) and nothing was changed.

## Auth

| Method | Path | Body | Notes |
|---|---|---|---|
| POST | `/api/auth/signup` | `{ name, email, password, companyName, state? }` | Creates a workspace; the user becomes Administrator. 5/min. |
| POST | `/api/auth/login` | `{ email, password }` | Sets the session cookie. 10/min. |
| POST | `/api/auth/logout` | | Ends the session. |
| POST | `/api/fy` | `{ year }` | Sets the financial-year cookie used by the UI (2026 = FY 2026-27). |
| GET | `/api/health` | | `{ ok: true }` when the database answers. No auth. |

## Invoices

| Method | Path | Notes |
|---|---|---|
| GET | `/api/invoices` | Query: `type` (sales/purchase), `status`, `party`, `from`, `to`, `q`, `sort`, `dir`, `page`, `pageSize` (default 25). |
| POST | `/api/invoices` | `{ invoice: InvoiceInput, finalise?: boolean }`. Creates a draft, or creates and finalises. |
| GET | `/api/invoices/{id}` | Invoice, lines, tax breakdown, payments, credit notes, documents, revisions, status. |
| PATCH | `/api/invoices/{id}` | `{ invoice: InvoiceInput }`. Drafts only. |
| POST | `/api/invoices/{id}/actions` | `{ action, ... }`, see below. |
| GET | `/api/invoices/{id}/pdf` | PDF file. Add `?inline=1` to view in the browser. |

`InvoiceInput`:

```json
{
  "type": "sales",
  "number": null,
  "partyId": "uuid",
  "issueDate": "2026-12-10",
  "dueDate": "2026-12-25",
  "pricingMode": "exclusive",
  "placeOfSupply": "Telangana",
  "currency": "INR",
  "lines": [
    { "name": "Consulting retainer", "hsnSac": "998361", "quantity": "1", "unitPrice": "10000", "discount": "0", "taxRateId": "uuid" }
  ],
  "additionalCharges": "0",
  "notes": "", "terms": "", "poNumber": null, "reference": null
}
```

`number` empty = next automatic number (sales). Purchases need the vendor's number. Instead of `partyId` you can send `newParty: { kind, name, gstin, state, billingAddress, email }`. Tax amounts are always calculated on the server; any totals sent are ignored.

Actions on `/api/invoices/{id}/actions`:

| `action` | Extra fields | Effect |
|---|---|---|
| `finalise` | | Locks the invoice, freezes tax, posts the journal. |
| `payment` | `payment: PaymentInput`; header `Idempotency-Key` | Records a payment against this invoice. |
| `credit_note` | `amount`, `reason`, `issueDate?` | Issues a credit note (GST reversed proportionally). |
| `revise` | `invoice: InvoiceInput`, `reason` | Keeps the old version, reopens as a draft revision. |
| `duplicate` | | Returns `{ id }` of a new draft copy. |
| `dispute` / `undispute` | `reason?` | Sets or clears the disputed flag. |
| `cancel` | `reason` | Only when nothing is paid or credited. Posts reversing entries. |

## Invoice uploads

| Method | Path | Notes |
|---|---|---|
| GET | `/api/invoices/upload` | Upload history. |
| POST | `/api/invoices/upload` | `multipart/form-data`, one or more `files`. Returns per-file `outcome` (`pending_review`, `duplicate`, `failed`) with extracted candidates, field confidence and duplicate checks. 30/min. |
| POST | `/api/invoices/upload/{id}` | `{ action: "confirm", candidateIndex, party: {...}, invoice: {...} }` creates the invoice after re-running duplicate checks; `{ action: "discard" }` drops it. |
| GET | `/api/documents/{id}` | Returns `{ url }`, a short-lived signed link. Fetching that link returns the original file. |

## Payments

`PaymentInput`:

```json
{
  "direction": "received",
  "partyId": "uuid",
  "paymentDate": "2026-12-10",
  "amount": "8000.00",
  "method": "bank_transfer",
  "bankAccountId": "uuid",
  "reference": "N101200999",
  "allocations": [{ "invoiceId": "uuid", "amount": "7000.00" }]
}
```

Any amount not allocated is kept as unapplied credit for the party.

| Method | Path | Notes |
|---|---|---|
| GET | `/api/payments` | Payments with allocations and unapplied amounts. |
| POST | `/api/payments` | `PaymentInput`; send `Idempotency-Key` to make retries safe. |
| POST | `/api/payments/{id}` | `{ action: "reverse", reason }` or `{ action: "apply", invoiceId, amount }` (apply unapplied credit). |

## Parties

| Method | Path | Notes |
|---|---|---|
| GET | `/api/parties` | Customers and vendors. |
| POST | `/api/parties` | `{ kind: "customer" | "vendor" | "both", name, gstin?, state?, billingAddress?, email?, phone? }`. GSTIN format is validated, the state is filled from its first two digits, and it is unique per workspace. |

## Bank

| Method | Path | Notes |
|---|---|---|
| GET | `/api/bank/accounts` | Accounts with masked numbers and balances. `?reveal={id}` returns the full number for one account (10/min, audited). |
| POST | `/api/bank/accounts` | `{ bankName, nickname, holderName, accountType, accountNumber, ifsc, branch?, currency?, openingBalance, openingBalanceDate }`. The number is encrypted at rest. |
| GET | `/api/bank/statements` | Imported and staged statements. |
| POST | `/api/bank/statements` | `multipart/form-data`: `file`, `bankAccountId`, `password?`. Parses and stages the file, returns detected columns, a preview, balance checks and flagged rows. The password is used once and not stored. |
| POST | `/api/bank/statements/{id}` | `{ action: "map", mapping }` re-parses with your column mapping; `{ action: "import", includeReviewRows?: number[] }` imports new lines and runs automatic reconciliation; `{ action: "discard" }`. |
| GET | `/api/bank/transactions` | Query: `bank`, `status` (unreconciled/partial/reconciled/open), `direction`, `from`, `to`, `q`, `page`, `pageSize` (default 50). |
| GET | `/api/bank/transactions/{id}` | One line with scored match candidates and its reconciliation history. |
| POST | `/api/bank/transactions/{id}` | Reconcile, see below. |
| POST | `/api/reconciliations/{id}` | `{ reason }`. Unreconciles: reverses the payment and journal entries, keeps the history. |

Reconcile bodies for `/api/bank/transactions/{id}`:

```json
{ "mode": "invoices", "input": { "allocations": [{ "invoiceId": "uuid", "amount": "4000.00" }], "partyId": "uuid", "advanceAmount": "0" } }
{ "mode": "link", "paymentId": "uuid" }
{ "mode": "post", "kind": "bank_charge" | "interest" | "other_income" | "other_expense" | "internal_transfer", "counterBankAccountId": "uuid", "note": "" }
```

`advanceAmount` keeps part of the line as unapplied credit for `partyId`. Allocations must belong to one party and cannot exceed the bank line or any invoice's outstanding amount.

## GST

| Method | Path | Notes |
|---|---|---|
| GET | `/api/tax-rates` | All rates with usage counts. |
| POST | `/api/tax-rates` | `{ name, percentage, category, description, jurisdiction, effectiveFrom, effectiveTo?, active }`. |
| PATCH | `/api/tax-rates/{id}` | Same fields plus `reason`. The percentage of a rate already used on an invoice cannot change. |
| GET | `/api/reports/gst` | Query: `from`, `to`, `type`, `party`, `rate`. Totals plus breakdowns by month, component, rate and party. |

## Accounts and reports

| Method | Path | Notes |
|---|---|---|
| GET | `/api/reports/accounts` | Query: `from`, `to`, `party`, `type`, `bank`, `view` = `summary` (default) / `ledger` (with `account=AR|AP`) / `journal` / `trial`. |
| GET | `/api/export` | Query: `report`, `format` = `csv` / `xlsx` / `pdf`, plus the same filters. Reports: `invoices`, `receivables`, `payables`, `ledger`, `bank-transactions`, `reconciliation`, `gst-sales`, `gst-purchase`, `gst-rates`, `gst-itc`, `gst-liability`. Every export is written to the audit log. |
| GET | `/api/search` | `?q=` invoice number, party, GSTIN, UTR or amount. |

## Workspace

| Method | Path | Notes |
|---|---|---|
| PUT | `/api/settings` | `{ kind: "profile", data }` (company, GSTIN, state, address, logo, bank details, invoice prefix) or `{ kind: "app", data }` (auto-reconcile on/off and threshold, reminders). |
| GET / POST / DELETE | `/api/members` | List; add `{ email, name, role, password }` (temporary password); remove `?user={id}`. Administrator only. |
| POST | `/api/periods/{id}` | `{ locked: boolean, reason? }`. Reason required to unlock. |
| GET | `/api/audit` | Audit entries with before/after values. |
| GET / POST | `/api/notifications` | List; mark read with `{ ids? }` (omit for all). |

## Permissions

| Permission | Admin | Finance Manager | Accountant | Auditor |
|---|---|---|---|---|
| read, export | ✓ | ✓ | ✓ | ✓ |
| invoice.write, invoice.finalise, payment.write, bank.write, reconcile | ✓ | ✓ | ✓ | |
| invoice.cancel, tax.manage, period.lock, settings.manage | ✓ | ✓ | | |
| members.manage | ✓ | | | |
