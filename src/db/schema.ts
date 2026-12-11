import { sql } from "drizzle-orm";
import {
  pgTable,
  pgEnum,
  uuid,
  text,
  timestamp,
  date,
  numeric,
  integer,
  boolean,
  jsonb,
  uniqueIndex,
  index,
  primaryKey,
} from "drizzle-orm/pg-core";

// Money is numeric(18,2); quantities/unit prices numeric(18,4); rates numeric(7,4).
// Drizzle returns numeric as string, which is converted with decimal.js — never Number().
const money = (name: string) => numeric(name, { precision: 18, scale: 2 });
const id = () => uuid("id").primaryKey().defaultRandom();
const orgId = () => uuid("org_id").notNull().references(() => organisations.id, { onDelete: "restrict" });
const createdAt = () => timestamp("created_at", { withTimezone: true }).notNull().defaultNow();

export const roleEnum = pgEnum("role", ["admin", "finance_manager", "accountant", "auditor"]);
export const partyKindEnum = pgEnum("party_kind", ["customer", "vendor", "both"]);
export const invoiceTypeEnum = pgEnum("invoice_type", ["sales", "purchase"]);
export const invoiceStateEnum = pgEnum("invoice_state", ["draft", "finalised", "cancelled"]);
export const pricingModeEnum = pgEnum("pricing_mode", ["exclusive", "inclusive"]);
export const supplyTypeEnum = pgEnum("supply_type", ["intra_state", "intra_ut", "inter_state", "export"]);
export const taxCategoryEnum = pgEnum("tax_category", ["standard", "zero_rated", "exempt", "non_taxable"]);
export const directionEnum = pgEnum("direction", ["credit", "debit"]);
export const paymentDirectionEnum = pgEnum("payment_direction", ["received", "made"]);
export const reconStatusEnum = pgEnum("recon_status", ["unreconciled", "partial", "reconciled", "excluded"]);
export const ledgerTypeEnum = pgEnum("ledger_type", ["asset", "liability", "equity", "income", "expense"]);
export const uploadKindEnum = pgEnum("upload_kind", ["invoice", "statement"]);
export const uploadOutcomeEnum = pgEnum("upload_outcome", [
  "pending_review",
  "success",
  "duplicate",
  "conflict",
  "failed",
  "discarded",
]);

// ---------------------------------------------------------------- identity
export const users = pgTable("users", {
  id: id(),
  email: text("email").notNull().unique(),
  name: text("name").notNull(),
  passwordHash: text("password_hash").notNull(),
  createdAt: createdAt(),
});

export const organisations = pgTable("organisations", {
  id: id(),
  name: text("name").notNull(),
  isDemo: boolean("is_demo").notNull().default(false),
  createdAt: createdAt(),
});

export const organisationMembers = pgTable(
  "organisation_members",
  {
    orgId: orgId(),
    userId: uuid("user_id").notNull().references(() => users.id),
    role: roleEnum("role").notNull(),
    createdAt: createdAt(),
  },
  (t) => [primaryKey({ columns: [t.orgId, t.userId] })],
);

export const sessions = pgTable("sessions", {
  // sha256 of the cookie token; the raw token is never stored
  id: text("id").primaryKey(),
  userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  orgId: orgId(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  createdAt: createdAt(),
});

export const businessProfiles = pgTable("business_profiles", {
  orgId: uuid("org_id").primaryKey().references(() => organisations.id),
  companyName: text("company_name").notNull(),
  logoDataUrl: text("logo_data_url"),
  letterhead: jsonb("letterhead").$type<import("@/lib/letterhead").Letterhead>(),
  address: text("address").notNull().default(""),
  state: text("state").notNull().default(""),
  stateIsUT: boolean("state_is_ut").notNull().default(false),
  country: text("country").notNull().default("India"),
  gstin: text("gstin"),
  pan: text("pan"),
  email: text("email"),
  phone: text("phone"),
  bankDetails: text("bank_details").notNull().default(""),
  paymentInstructions: text("payment_instructions").notNull().default(""),
  invoicePrefix: text("invoice_prefix").notNull().default("INV-"),
  nextInvoiceSeq: integer("next_invoice_seq").notNull().default(1),
  creditNotePrefix: text("credit_note_prefix").notNull().default("CN-"),
  nextCreditNoteSeq: integer("next_credit_note_seq").notNull().default(1),
  defaultTerms: text("default_terms").notNull().default(""),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

/** Extra businesses (sister companies, branches) that can issue sales invoices. The main business stays in business_profiles. */
export const sellerProfiles = pgTable(
  "seller_profiles",
  {
    id: id(),
    orgId: orgId(),
    companyName: text("company_name").notNull(),
    logoDataUrl: text("logo_data_url"),
    letterhead: jsonb("letterhead").$type<import("@/lib/letterhead").Letterhead>(),
    address: text("address").notNull().default(""),
    state: text("state").notNull().default(""),
    stateIsUT: boolean("state_is_ut").notNull().default(false),
    country: text("country").notNull().default("India"),
    gstin: text("gstin"),
    pan: text("pan"),
    email: text("email"),
    phone: text("phone"),
    bankDetails: text("bank_details").notNull().default(""),
    paymentInstructions: text("payment_instructions").notNull().default(""),
    invoicePrefix: text("invoice_prefix").notNull(),
    nextInvoiceSeq: integer("next_invoice_seq").notNull().default(1),
    defaultTerms: text("default_terms").notNull().default(""),
    archivedAt: timestamp("archived_at", { withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("seller_profiles_org_idx").on(t.orgId)],
);

export const applicationSettings = pgTable("application_settings", {
  orgId: uuid("org_id").primaryKey().references(() => organisations.id),
  autoReconcile: boolean("auto_reconcile").notNull().default(true),
  autoReconcileMinScore: integer("auto_reconcile_min_score").notNull().default(85),
  taxRounding: text("tax_rounding").notNull().default("line"), // line | invoice
  roundOffTotal: boolean("round_off_total").notNull().default(true),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

// ---------------------------------------------------------------- parties
// Customers and vendors share one table: a business can be both (kind = both).
export const parties = pgTable(
  "parties",
  {
    id: id(),
    orgId: orgId(),
    kind: partyKindEnum("kind").notNull(),
    name: text("name").notNull(),
    nameNormalised: text("name_normalised").notNull(),
    companyName: text("company_name"),
    billingAddress: text("billing_address").notNull().default(""),
    shippingAddress: text("shipping_address").notNull().default(""),
    email: text("email"),
    phone: text("phone"),
    gstin: text("gstin"),
    state: text("state").notNull().default(""),
    country: text("country").notNull().default("India"),
    createdAt: createdAt(),
  },
  (t) => [
    index("parties_org_idx").on(t.orgId),
    uniqueIndex("parties_org_gstin_uq").on(t.orgId, t.gstin).where(sql`${t.gstin} is not null`),
  ],
);

// ---------------------------------------------------------------- tax
export const taxRates = pgTable(
  "tax_rates",
  {
    id: id(),
    orgId: orgId(),
    name: text("name").notNull(),
    percentage: numeric("percentage", { precision: 7, scale: 4 }).notNull(),
    category: taxCategoryEnum("category").notNull().default("standard"),
    description: text("description").notNull().default(""),
    jurisdiction: text("jurisdiction").notNull().default("India"),
    effectiveFrom: date("effective_from").notNull(),
    effectiveTo: date("effective_to"),
    active: boolean("active").notNull().default(true),
    createdAt: createdAt(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("tax_rates_org_idx").on(t.orgId)],
);

// ---------------------------------------------------------------- invoices
export const invoices = pgTable(
  "invoices",
  {
    id: id(),
    orgId: orgId(),
    type: invoiceTypeEnum("type").notNull(),
    state: invoiceStateEnum("state").notNull().default("draft"),
    disputed: boolean("disputed").notNull().default(false),
    number: text("number").notNull(),
    numberNormalised: text("number_normalised").notNull(),
    partyId: uuid("party_id").notNull().references(() => parties.id),
    /** Sales only: which business issued it. Null means the main business profile. */
    sellerProfileId: uuid("seller_profile_id").references(() => sellerProfiles.id),
    issueDate: date("issue_date").notNull(),
    dueDate: date("due_date").notNull(),
    poNumber: text("po_number"),
    reference: text("reference"),
    currency: text("currency").notNull().default("INR"),
    paymentTerms: text("payment_terms"),
    notes: text("notes"),
    terms: text("terms"),
    pricingMode: pricingModeEnum("pricing_mode").notNull().default("exclusive"),
    placeOfSupply: text("place_of_supply").notNull().default(""),
    supplyType: supplyTypeEnum("supply_type").notNull().default("intra_state"),
    shippingAddress: text("shipping_address"),
    // Totals are a snapshot computed by the calculation engine at save time.
    subtotal: money("subtotal").notNull().default("0"),
    discountTotal: money("discount_total").notNull().default("0"),
    taxableTotal: money("taxable_total").notNull().default("0"),
    taxTotal: money("tax_total").notNull().default("0"),
    cgstTotal: money("cgst_total").notNull().default("0"),
    sgstTotal: money("sgst_total").notNull().default("0"),
    utgstTotal: money("utgst_total").notNull().default("0"),
    igstTotal: money("igst_total").notNull().default("0"),
    additionalCharges: money("additional_charges").notNull().default("0"),
    additionalChargesLabel: text("additional_charges_label"),
    roundOff: money("round_off").notNull().default("0"),
    grandTotal: money("grand_total").notNull().default("0"),
    fingerprint: text("fingerprint"),
    source: text("source").notNull().default("created"), // created | uploaded
    revision: integer("revision").notNull().default(1),
    finalisedAt: timestamp("finalised_at", { withTimezone: true }),
    cancelledAt: timestamp("cancelled_at", { withTimezone: true }),
    cancelReason: text("cancel_reason"),
    createdBy: uuid("created_by").references(() => users.id),
    createdAt: createdAt(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    // Duplicate prevention at database level: an invoice identity can exist only once.
    uniqueIndex("invoices_sales_number_uq").on(t.orgId, t.numberNormalised).where(sql`${t.type} = 'sales'`),
    uniqueIndex("invoices_purchase_number_uq")
      .on(t.orgId, t.partyId, t.numberNormalised)
      .where(sql`${t.type} = 'purchase'`),
    uniqueIndex("invoices_fingerprint_uq").on(t.orgId, t.fingerprint).where(sql`${t.fingerprint} is not null`),
    index("invoices_org_state_idx").on(t.orgId, t.type, t.state),
    index("invoices_party_idx").on(t.partyId),
  ],
);

export const invoiceItems = pgTable(
  "invoice_items",
  {
    id: id(),
    invoiceId: uuid("invoice_id").notNull().references(() => invoices.id, { onDelete: "cascade" }),
    position: integer("position").notNull(),
    name: text("name").notNull(),
    description: text("description"),
    hsnSac: text("hsn_sac"),
    quantity: numeric("quantity", { precision: 18, scale: 4 }).notNull(),
    unit: text("unit"),
    unitPrice: numeric("unit_price", { precision: 18, scale: 4 }).notNull(),
    discount: money("discount").notNull().default("0"),
    taxableAmount: money("taxable_amount").notNull(),
    taxRateId: uuid("tax_rate_id").references(() => taxRates.id),
    // snapshot of the rate used — never re-read from tax_rates after finalisation
    taxRateName: text("tax_rate_name").notNull(),
    taxRatePercent: numeric("tax_rate_percent", { precision: 7, scale: 4 }).notNull(),
    taxCategory: taxCategoryEnum("tax_category").notNull(),
    taxAmount: money("tax_amount").notNull(),
    cgst: money("cgst").notNull().default("0"),
    sgst: money("sgst").notNull().default("0"),
    utgst: money("utgst").notNull().default("0"),
    igst: money("igst").notNull().default("0"),
    total: money("total").notNull(),
  },
  (t) => [index("invoice_items_invoice_idx").on(t.invoiceId)],
);

// Per-rate tax snapshot written when an invoice is finalised. GST reports read from here.
export const invoiceTaxDetails = pgTable(
  "invoice_tax_details",
  {
    id: id(),
    invoiceId: uuid("invoice_id").notNull().references(() => invoices.id, { onDelete: "cascade" }),
    taxRateName: text("tax_rate_name").notNull(),
    taxRatePercent: numeric("tax_rate_percent", { precision: 7, scale: 4 }).notNull(),
    taxCategory: taxCategoryEnum("tax_category").notNull(),
    taxableAmount: money("taxable_amount").notNull(),
    cgst: money("cgst").notNull(),
    sgst: money("sgst").notNull(),
    utgst: money("utgst").notNull(),
    igst: money("igst").notNull(),
    taxAmount: money("tax_amount").notNull(),
  },
  (t) => [index("invoice_tax_details_invoice_idx").on(t.invoiceId)],
);

export const invoiceDocuments = pgTable(
  "invoice_documents",
  {
    id: id(),
    orgId: orgId(),
    invoiceId: uuid("invoice_id").references(() => invoices.id),
    fileName: text("file_name").notNull(),
    mimeType: text("mime_type").notNull(),
    sizeBytes: integer("size_bytes").notNull(),
    sha256: text("sha256").notNull(),
    storageKey: text("storage_key").notNull(),
    uploadedBy: uuid("uploaded_by").references(() => users.id),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("invoice_documents_org_sha_inv_uq").on(t.orgId, t.sha256, t.invoiceId), index("invoice_documents_sha_idx").on(t.orgId, t.sha256)],
);

export const invoiceRevisions = pgTable("invoice_revisions", {
  id: id(),
  invoiceId: uuid("invoice_id").notNull().references(() => invoices.id, { onDelete: "cascade" }),
  revision: integer("revision").notNull(),
  snapshot: jsonb("snapshot").notNull(),
  reason: text("reason"),
  createdBy: uuid("created_by").references(() => users.id),
  createdAt: createdAt(),
});

export const creditNotes = pgTable(
  "credit_notes",
  {
    id: id(),
    orgId: orgId(),
    invoiceId: uuid("invoice_id").notNull().references(() => invoices.id),
    number: text("number").notNull(),
    issueDate: date("issue_date").notNull(),
    reason: text("reason").notNull(),
    taxableAmount: money("taxable_amount").notNull(),
    taxAmount: money("tax_amount").notNull(),
    cgst: money("cgst").notNull().default("0"),
    sgst: money("sgst").notNull().default("0"),
    utgst: money("utgst").notNull().default("0"),
    igst: money("igst").notNull().default("0"),
    total: money("total").notNull(),
    createdBy: uuid("created_by").references(() => users.id),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("credit_notes_org_number_uq").on(t.orgId, t.number)],
);

// ---------------------------------------------------------------- bank
export const bankAccounts = pgTable(
  "bank_accounts",
  {
    id: id(),
    orgId: orgId(),
    bankName: text("bank_name").notNull(),
    holderName: text("holder_name").notNull(),
    nickname: text("nickname").notNull(),
    accountNumberEnc: text("account_number_enc").notNull(), // AES-256-GCM
    accountNumberHash: text("account_number_hash").notNull(), // HMAC, for uniqueness without decrypting
    accountLast4: text("account_last4").notNull(),
    ifsc: text("ifsc").notNull(),
    branch: text("branch").notNull().default(""),
    accountType: text("account_type").notNull(),
    currency: text("currency").notNull().default("INR"),
    openingBalance: money("opening_balance").notNull().default("0"),
    openingBalanceDate: date("opening_balance_date").notNull(),
    ledgerAccountId: uuid("ledger_account_id").notNull(),
    archived: boolean("archived").notNull().default(false),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("bank_accounts_org_number_uq").on(t.orgId, t.accountNumberHash)],
);

export const bankStatements = pgTable(
  "bank_statements",
  {
    id: id(),
    orgId: orgId(),
    bankAccountId: uuid("bank_account_id").notNull().references(() => bankAccounts.id),
    fileName: text("file_name").notNull(),
    sha256: text("sha256").notNull(),
    storageKey: text("storage_key").notNull(),
    status: text("status").notNull().default("preview"), // preview | imported | discarded
    periodFrom: date("period_from"),
    periodTo: date("period_to"),
    openingBalance: money("opening_balance"),
    closingBalance: money("closing_balance"),
    totalCredits: money("total_credits"),
    totalDebits: money("total_debits"),
    parsed: jsonb("parsed"), // staged rows + validation, cleared after import
    validation: jsonb("validation"),
    detectedCount: integer("detected_count").notNull().default(0),
    importedCount: integer("imported_count").notNull().default(0),
    duplicateCount: integer("duplicate_count").notNull().default(0),
    reviewCount: integer("review_count").notNull().default(0),
    failedCount: integer("failed_count").notNull().default(0),
    uploadedBy: uuid("uploaded_by").references(() => users.id),
    importedAt: timestamp("imported_at", { withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex("bank_statements_imported_sha_uq")
      .on(t.bankAccountId, t.sha256)
      .where(sql`${t.status} = 'imported'`),
  ],
);

export const bankTransactions = pgTable(
  "bank_transactions",
  {
    id: id(),
    orgId: orgId(),
    bankAccountId: uuid("bank_account_id").notNull().references(() => bankAccounts.id),
    statementId: uuid("statement_id").references(() => bankStatements.id),
    txnDate: date("txn_date").notNull(),
    valueDate: date("value_date"),
    description: text("description").notNull(),
    descriptionNormalised: text("description_normalised").notNull(),
    reference: text("reference"),
    utr: text("utr"),
    chequeNumber: text("cheque_number"),
    direction: directionEnum("direction").notNull(),
    amount: money("amount").notNull(),
    runningBalance: money("running_balance"),
    category: text("category").notNull().default("other"),
    fingerprint: text("fingerprint").notNull(),
    occurrence: integer("occurrence").notNull().default(1),
    reconStatus: reconStatusEnum("recon_status").notNull().default("unreconciled"),
    excludedReason: text("excluded_reason"),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex("bank_txn_fingerprint_uq").on(t.bankAccountId, t.fingerprint, t.occurrence),
    index("bank_txn_org_date_idx").on(t.orgId, t.txnDate),
    index("bank_txn_recon_idx").on(t.orgId, t.reconStatus),
  ],
);

// ---------------------------------------------------------------- payments
export const payments = pgTable(
  "payments",
  {
    id: id(),
    orgId: orgId(),
    direction: paymentDirectionEnum("direction").notNull(),
    partyId: uuid("party_id").references(() => parties.id),
    paymentDate: date("payment_date").notNull(),
    amount: money("amount").notNull(),
    method: text("method").notNull(), // bank_transfer | upi | cheque | cash | card | other
    bankAccountId: uuid("bank_account_id").references(() => bankAccounts.id),
    bankTransactionId: uuid("bank_transaction_id").references(() => bankTransactions.id),
    reference: text("reference"),
    notes: text("notes"),
    status: text("status").notNull().default("active"), // active | reversed
    idempotencyKey: text("idempotency_key"),
    createdBy: uuid("created_by").references(() => users.id),
    createdAt: createdAt(),
    reversedAt: timestamp("reversed_at", { withTimezone: true }),
  },
  (t) => [
    index("payments_org_idx").on(t.orgId, t.direction),
    uniqueIndex("payments_idem_uq").on(t.orgId, t.idempotencyKey).where(sql`${t.idempotencyKey} is not null`),
  ],
);

// An allocation applies part of a payment, or a credit note, to an invoice.
export const paymentAllocations = pgTable(
  "payment_allocations",
  {
    id: id(),
    orgId: orgId(),
    invoiceId: uuid("invoice_id").notNull().references(() => invoices.id),
    paymentId: uuid("payment_id").references(() => payments.id),
    creditNoteId: uuid("credit_note_id").references(() => creditNotes.id),
    amount: money("amount").notNull(),
    allocatedOn: date("allocated_on").notNull(),
    status: text("status").notNull().default("active"),
    createdBy: uuid("created_by").references(() => users.id),
    createdAt: createdAt(),
    reversedAt: timestamp("reversed_at", { withTimezone: true }),
  },
  (t) => [index("alloc_invoice_idx").on(t.invoiceId, t.status), index("alloc_payment_idx").on(t.paymentId)],
);

export const reconciliationRecords = pgTable(
  "reconciliation_records",
  {
    id: id(),
    orgId: orgId(),
    bankTransactionId: uuid("bank_transaction_id").notNull().references(() => bankTransactions.id),
    paymentId: uuid("payment_id").references(() => payments.id),
    kind: text("kind").notNull(), // invoice_payment | linked_payment | advance | bank_charge | interest | internal_transfer | other_income | other_expense
    amount: money("amount").notNull(),
    confidence: integer("confidence"),
    method: text("method").notNull(), // auto | manual
    details: jsonb("details"),
    status: text("status").notNull().default("active"),
    createdBy: uuid("created_by").references(() => users.id),
    createdAt: createdAt(),
    reversedAt: timestamp("reversed_at", { withTimezone: true }),
    reversedBy: uuid("reversed_by").references(() => users.id),
    reversalReason: text("reversal_reason"),
  },
  (t) => [index("recon_txn_idx").on(t.bankTransactionId, t.status)],
);

// ---------------------------------------------------------------- ledger
export const ledgerAccounts = pgTable(
  "ledger_accounts",
  {
    id: id(),
    orgId: orgId(),
    code: text("code").notNull(),
    name: text("name").notNull(),
    type: ledgerTypeEnum("type").notNull(),
    systemKey: text("system_key"),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex("ledger_accounts_org_code_uq").on(t.orgId, t.code),
    uniqueIndex("ledger_accounts_org_key_uq").on(t.orgId, t.systemKey).where(sql`${t.systemKey} is not null`),
  ],
);

export const journalEntries = pgTable(
  "journal_entries",
  {
    id: id(),
    orgId: orgId(),
    entryDate: date("entry_date").notNull(),
    memo: text("memo").notNull(),
    sourceType: text("source_type").notNull(),
    sourceId: uuid("source_id"),
    reversesId: uuid("reverses_id"),
    createdBy: uuid("created_by").references(() => users.id),
    createdAt: createdAt(),
  },
  (t) => [index("journal_org_date_idx").on(t.orgId, t.entryDate), index("journal_source_idx").on(t.sourceType, t.sourceId)],
);

export const journalEntryLines = pgTable(
  "journal_entry_lines",
  {
    id: id(),
    entryId: uuid("entry_id").notNull().references(() => journalEntries.id, { onDelete: "cascade" }),
    accountId: uuid("account_id").notNull().references(() => ledgerAccounts.id),
    debit: money("debit").notNull().default("0"),
    credit: money("credit").notNull().default("0"),
    partyId: uuid("party_id").references(() => parties.id),
    invoiceId: uuid("invoice_id").references(() => invoices.id),
    description: text("description"),
  },
  (t) => [index("jel_entry_idx").on(t.entryId), index("jel_account_idx").on(t.accountId)],
);

// ---------------------------------------------------------------- operations
export const uploadHistory = pgTable(
  "upload_history",
  {
    id: id(),
    orgId: orgId(),
    kind: uploadKindEnum("kind").notNull(),
    fileName: text("file_name").notNull(),
    sha256: text("sha256").notNull(),
    mimeType: text("mime_type"),
    sizeBytes: integer("size_bytes"),
    storageKey: text("storage_key"),
    outcome: uploadOutcomeEnum("outcome").notNull(),
    message: text("message"),
    extracted: jsonb("extracted"),
    relatedInvoiceId: uuid("related_invoice_id").references(() => invoices.id),
    relatedStatementId: uuid("related_statement_id").references(() => bankStatements.id),
    uploadedBy: uuid("uploaded_by").references(() => users.id),
    createdAt: createdAt(),
  },
  (t) => [index("upload_history_org_idx").on(t.orgId, t.createdAt)],
);

export const idempotencyKeys = pgTable(
  "idempotency_keys",
  {
    orgId: orgId(),
    key: text("key").notNull(),
    response: jsonb("response"),
    createdAt: createdAt(),
  },
  (t) => [primaryKey({ columns: [t.orgId, t.key] })],
);

export const auditLogs = pgTable(
  "audit_logs",
  {
    id: id(),
    orgId: orgId(),
    userId: uuid("user_id").references(() => users.id),
    action: text("action").notNull(),
    entityType: text("entity_type").notNull(),
    entityId: text("entity_id"),
    before: jsonb("before"),
    after: jsonb("after"),
    reason: text("reason"),
    createdAt: createdAt(),
  },
  (t) => [index("audit_org_idx").on(t.orgId, t.createdAt)],
);

export const notifications = pgTable(
  "notifications",
  {
    id: id(),
    orgId: orgId(),
    kind: text("kind").notNull(),
    severity: text("severity").notNull().default("info"), // info | success | warning | error
    title: text("title").notNull(),
    body: text("body").notNull().default(""),
    link: text("link"),
    dedupeKey: text("dedupe_key"),
    readAt: timestamp("read_at", { withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [
    index("notifications_org_idx").on(t.orgId, t.createdAt),
    uniqueIndex("notifications_dedupe_uq").on(t.orgId, t.dedupeKey).where(sql`${t.dedupeKey} is not null`),
  ],
);

export const financialPeriods = pgTable(
  "financial_periods",
  {
    id: id(),
    orgId: orgId(),
    label: text("label").notNull(),
    startDate: date("start_date").notNull(),
    endDate: date("end_date").notNull(),
    locked: boolean("locked").notNull().default(false),
    lockedBy: uuid("locked_by").references(() => users.id),
    lockedAt: timestamp("locked_at", { withTimezone: true }),
  },
  (t) => [uniqueIndex("financial_periods_org_range_uq").on(t.orgId, t.startDate, t.endDate)],
);
