import { createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { sendSms } from "@/lib/notify/twilio";

vi.mock("@/lib/notify/twilio", () => ({ sendSms: vi.fn() }));
import { NextRequest } from "next/server";
import { handleEmailIntake, quoteMatchesJobNumber, type EmailIntakeStore, type IntakeJob } from "@/lib/crm/email-intake";
import { applyInstallationInvoiceCostOnly } from "@/lib/crm/installation-invoices";
import { EMAIL_INTAKE_ACTOR } from "./constants";
import { dispatchEmailIntake } from "./dispatch";
import { zelleHubExternalId } from "./payment";

const QUOTE = "11111111-1111-4111-8111-111111111111";
const OTHER = "44444444-4444-4444-8444-444444444444";
const JOB = "22222222-2222-4222-8222-222222222222";
const OTHER_JOB = "55555555-5555-4555-8555-555555555555";
const ENTRY = "33333333-3333-4333-8333-333333333333";

type Row = Record<string, any>;
type Tables = Record<string, Row[]>;

function quote(id: string, jobId: string, number: string, status = "sold") {
  return {
    id,
    job_id: jobId,
    quote_number: number,
    status,
    quote_total: 1000,
    materials_cost: 300,
    sold_by: "jessica",
    sold_at: "2026-06-01T00:00:00.000Z",
    approved_at: null,
    ordered_at: null
  };
}

function entry(overrides: Row = {}) {
  return {
    id: ENTRY,
    quote_id: QUOTE,
    job_id: JOB,
    customer_name: "Ada Lovelace",
    sold_date: "2026-06-01",
    total_amount: 1000,
    cogs_amount: 300,
    sales_owner: "jessica",
    installation_invoice_amount: 0,
    installation_invoice_number: null,
    installation_invoice_document_id: null,
    installation_invoice_paid_amount: 0,
    installation_match_status: null,
    updated_at: "rev-1",
    meta: { retain: "yes" },
    ...overrides
  };
}

function seed(overrides: Partial<Tables> = {}): Tables {
  return {
    crm_quotes: [quote(QUOTE, JOB, "805-1001")],
    crm_jobs: [{ id: JOB, customer_name: "Ada Lovelace" }, { id: OTHER_JOB, customer_name: "Grace Hopper" }],
    crm_quote_bookkeeping_entries: [entry()],
    crm_installation_invoice_emails: [],
    crm_quote_bookkeeping_payments: [],
    crm_activity_events: [],
    ...overrides
  };
}

function memory(initial: Tables = seed()) {
  const tables: Tables = structuredClone(initial);
  const writes: Array<{ table: string; op: string }> = [];
  function from(table: string) {
    let op = "select";
    let payload: Row | null = null;
    const filters: Array<(row: Row) => boolean> = [];
    let cap = 100;
    const rows = () => (tables[table] ||= []);
    const exec = () => {
      const all = rows();
      if (op === "select") return { error: null, rows: all.filter((row) => filters.every((filter) => filter(row))).slice(0, cap) };
      if (op === "insert") {
        if (
          table === "crm_quote_bookkeeping_payments"
          && payload?.external_source
          && payload.external_id
          && all.some((row) => row.external_source === payload?.external_source && row.external_id === payload?.external_id)
        ) {
          return { error: { code: "23505", message: "duplicate" }, rows: [] };
        }
        const row = { id: payload?.id || crypto.randomUUID(), created_at: new Date().toISOString(), updated_at: "rev-new", ...payload };
        all.push(row);
        writes.push({ table, op });
        return { error: null, rows: [row] };
      }
      if (op === "update") {
        const matched = all.filter((row) => filters.every((filter) => filter(row)));
        if (!matched.length) return { error: { message: "changed" }, rows: [] };
        for (const row of matched) Object.assign(row, payload, { updated_at: "rev-next" });
        writes.push({ table, op });
        return { error: null, rows: matched };
      }
      const key = String(payload?.gmail_message_id || "");
      const existing = all.find((row) => row.gmail_message_id === key);
      if (existing) {
        Object.assign(existing, payload, { updated_at: "rev-next" });
        writes.push({ table, op: "upsert" });
        return { error: null, rows: [existing] };
      }
      const row = { id: crypto.randomUUID(), created_at: new Date().toISOString(), updated_at: "rev-new", ...payload };
      all.push(row);
      writes.push({ table, op: "upsert" });
      return { error: null, rows: [row] };
    };
    const done = () => {
      const result = exec();
      return { data: result.error ? null : result.rows, error: result.error };
    };
    const one = (single: boolean) => {
      const result = exec();
      if (result.error) return { data: null, error: result.error };
      if (single ? result.rows.length !== 1 : result.rows.length > 1) {
        return { data: null, error: { message: "row count", code: "PGRST116" } };
      }
      return { data: result.rows[0] || null, error: null };
    };
    const query: any = {
      select() { return query; },
      eq(key: string, value: unknown) { filters.push((row) => row[key] === value); return query; },
      in(key: string, values: unknown[]) { filters.push((row) => values.includes(row[key])); return query; },
      contains(key: string, value: Row) {
        filters.push((row) => {
          const stored = row[key];
          return Boolean(stored && typeof stored === "object" && Object.entries(value).every(([name, expected]) => stored[name] === expected));
        });
        return query;
      },
      limit(count: number) { cap = count; return query; },
      insert(row: Row) { op = "insert"; payload = row; return query; },
      update(row: Row) { op = "update"; payload = row; return query; },
      upsert(row: Row) { op = "upsert"; payload = row; return query; },
      maybeSingle: async () => one(false),
      single: async () => one(true),
      then(resolve: (value: { data: Row[] | null; error: { message: string; code?: string } | null }) => unknown, reject?: (error: unknown) => unknown) {
        return Promise.resolve(done()).then(resolve, reject);
      }
    };
    return query;
  }
  return { from, tables, writes };
}

function invoice(overrides: Row = {}) {
  return {
    type: "INSTALL_INVOICE",
    message_id: "msg-1",
    quote_id: QUOTE,
    job_number: "805-1001",
    invoice: { invoice_number: "INV-12", amount: 350, subject: "Invoice INV-12 from MTS Installations" },
    ...overrides
  };
}

function payment(overrides: Row = {}, paymentOverrides: Row = {}) {
  return {
    type: "PAYMENT",
    message_id: "pay-msg-1",
    quote_id: QUOTE,
    job_number: "805-1001",
    payment: {
      processor: "stripe",
      reference: "pi_123",
      stripe_account_id: "acct_123",
      amount: 125.5,
      paid_at: "2026-11-01",
      purpose: "deposit",
      ...paymentOverrides
    },
    ...overrides
  };
}

function ledgerOf(db: ReturnType<typeof memory>) {
  return db.tables.crm_quote_bookkeeping_entries[0];
}

describe("INSTALL_INVOICE", () => {
  it("writes the same ledger cost the installation-invoice cron applies", async () => {
    const throughIntake = memory();
    const direct = memory();
    const result = await dispatchEmailIntake(throughIntake as never, invoice());
    await applyInstallationInvoiceCostOnly(
      direct as never,
      {
        source: "entry",
        customerName: "Ada Lovelace",
        jobId: JOB,
        quoteId: QUOTE,
        entryId: ENTRY,
        totalAmount: 1000,
        cogsAmount: 300,
        salesOwner: "jessica",
        soldDate: "2026-06-01",
        existingInstallationAmount: 0,
        existingInstallationMatchStatus: null,
        quoteNumber: "805-1001",
        mtsJobNumbers: []
      },
      {
        customerName: "Ada Lovelace",
        invoiceAmount: 350,
        invoiceNumber: "INV-12",
        contractNumber: "805-1001",
        mtsJobNumber: null,
        confidence: 1,
        amountConfidence: 1,
        text: "Invoice INV-12 from MTS Installations"
      },
      { id: "msg-1", threadId: "msg-1" },
      EMAIL_INTAKE_ACTOR
    );

    expect(result).toMatchObject({ handled: true, status: 200, body: { reused: false, quote_id: QUOTE, job_id: JOB, job_number: "805-1001", invoice: { amount: 350, invoice_number: "INV-12", document_id: "msg-1" } } });
    const intakeMeta = { ...ledgerOf(throughIntake).meta };
    const directMeta = { ...ledgerOf(direct).meta };
    delete intakeMeta.installationInvoiceAppliedAt;
    delete directMeta.installationInvoiceAppliedAt;
    expect(intakeMeta).toEqual(directMeta);
    expect(ledgerOf(throughIntake)).toMatchObject({
      installation_invoice_amount: ledgerOf(direct).installation_invoice_amount,
      installation_invoice_document_id: ledgerOf(direct).installation_invoice_document_id,
      installation_invoice_number: ledgerOf(direct).installation_invoice_number,
      installation_invoice_url: ledgerOf(direct).installation_invoice_url,
      installation_match_status: "matched",
      total_amount: 1000,
      cogs_amount: 300,
      meta: { retain: "yes", installationInvoiceSource: "gmail", installationInvoiceMessageId: "msg-1", installationInvoiceAppliedBy: EMAIL_INTAKE_ACTOR }
    });
    expect(throughIntake.tables.crm_installation_invoice_emails[0]).toMatchObject({
      gmail_message_id: "msg-1",
      match_status: "matched",
      extracted_invoice_amount: 350,
      extracted_invoice_number: "INV-12",
      matched_quote_id: QUOTE,
      email_url: "https://mail.google.com/mail/u/0/#inbox/msg-1",
      raw: { emailKind: "installation_invoice", source: "805-financial", document_id: "msg-1" }
    });
    expect(throughIntake.writes.map((write) => write.table)).toEqual(["crm_quote_bookkeeping_entries", "crm_installation_invoice_emails"]);
  });

  it("replays the same message without a second ledger write", async () => {
    const db = memory();
    await dispatchEmailIntake(db as never, invoice());
    const writes = db.writes.length;
    const again = await dispatchEmailIntake(db as never, invoice());
    expect(again).toMatchObject({ status: 200, body: { reused: true } });
    expect(db.writes).toHaveLength(writes);
    expect(db.tables.crm_quote_bookkeeping_entries).toHaveLength(1);
  });

  it("is idempotent on an idempotency key and rejects a conflicting replay", async () => {
    const db = memory();
    await dispatchEmailIntake(db as never, invoice({ idempotency_key: "invoice-key" }));
    const writes = db.writes.length;
    const replay = await dispatchEmailIntake(db as never, invoice({ message_id: "msg-2", idempotency_key: "invoice-key" }));
    expect(replay).toMatchObject({ status: 200, body: { reused: true } });
    expect(db.writes).toHaveLength(writes);
    const conflict = await dispatchEmailIntake(db as never, invoice({ idempotency_key: "invoice-key", invoice: { invoice_number: "INV-12", amount: 400 } }));
    expect(conflict).toMatchObject({ status: 409 });
    expect(ledgerOf(db).installation_invoice_amount).toBe(350);
  });

  it("does not replace an invoice already recorded for the quote", async () => {
    const db = memory();
    await dispatchEmailIntake(db as never, invoice());
    const skipped = await dispatchEmailIntake(db as never, invoice({ message_id: "msg-2" }));
    expect(skipped).toMatchObject({ status: 200, body: { reused: true } });
    expect(db.tables.crm_installation_invoice_emails.map((row) => row.match_status)).toEqual(["matched", "skipped"]);
    expect(ledgerOf(db).installation_invoice_amount).toBe(350);
    const clash = await dispatchEmailIntake(db as never, invoice({ message_id: "msg-3", invoice: { invoice_number: "INV-99", amount: 80 } }));
    expect(clash).toMatchObject({ status: 409 });
    expect(ledgerOf(db).installation_invoice_number).toBe("INV-12");
  });

  it("supports dry_run and returns 422 for an invalid invoice", async () => {
    const db = memory();
    const preview = await dispatchEmailIntake(db as never, invoice({ dry_run: true }));
    expect(preview).toMatchObject({
      status: 200,
      body: { dry_run: true, reused: false, would_write: { ledger: { installation_invoice_amount: 350, installation_invoice_number: "INV-12", installation_match_status: "matched" } } }
    });
    expect(db.writes).toEqual([]);
    expect(ledgerOf(db).installation_invoice_amount).toBe(0);
    const invalid = await dispatchEmailIntake(db as never, invoice({ invoice: { invoice_number: "INV-12", amount: 10.555 } }));
    expect(invalid).toMatchObject({ status: 422 });
    expect(db.writes).toEqual([]);
  });

  it("returns 409 when the job number is ambiguous or disagrees with quote_id", async () => {
    const ambiguous = memory(seed({
      crm_quotes: [quote(QUOTE, JOB, "805-1001"), quote(OTHER, OTHER_JOB, "805-1001")]
    }));
    expect(await dispatchEmailIntake(ambiguous as never, invoice({ quote_id: undefined }))).toMatchObject({ status: 409 });
    expect(ambiguous.writes).toEqual([]);
    const disagree = memory();
    expect(await dispatchEmailIntake(disagree as never, invoice({ job_number: "805-9999" }))).toMatchObject({ status: 409 });
    expect(disagree.writes).toEqual([]);
    expect(await dispatchEmailIntake(memory() as never, { type: "INSTALL_INVOICE", message_id: "msg-1", invoice: { invoice_number: "INV-12", amount: 10 } })).toMatchObject({ status: 422 });
  });
});

describe("PAYMENT", () => {
  it("records stripe, square, and zelle payments without changing the quote", async () => {
    const db = memory();
    const stripe = await dispatchEmailIntake(db as never, payment());
    const square = await dispatchEmailIntake(db as never, payment({ message_id: "pay-msg-2" }, { processor: "square", reference: "sq_123", purpose: "balance", stripe_account_id: undefined }));
    const zelle = await dispatchEmailIntake(db as never, payment({ message_id: "pay-msg-3" }, { processor: "zelle", reference: "ZELLE-9", purpose: "full", stripe_account_id: undefined }));
    expect(stripe).toMatchObject({ status: 200, body: { reused: false, payment: { external_source: "stripe", external_id: "acct_123:pi_123", processor: "stripe" } } });
    expect(square).toMatchObject({ status: 200, body: { payment: { external_source: "square", external_id: "sq_123" } } });
    expect(zelle).toMatchObject({ status: 200, body: { payment: { external_source: "zelle", external_id: "ZELLE-9" } } });
    expect(db.tables.crm_quote_bookkeeping_payments.map((row) => [row.external_source, row.payment_type, row.payment_label, row.amount])).toEqual([
      ["stripe", "credit_card", "Stripe deposit", 125.5],
      ["square", "credit_card", "Balance payment", 125.5],
      ["zelle", "zelle", "Balance payment", 125.5]
    ]);
    expect(db.tables.crm_quotes[0].status).toBe("sold");
    expect(db.writes.every((write) => write.table === "crm_quote_bookkeeping_payments" || write.table === "crm_activity_events")).toBe(true);
    expect(db.tables.crm_activity_events).toHaveLength(3);
  });

  it("dedupes a repeated processor reference and a repeated idempotency key", async () => {
    const db = memory();
    await dispatchEmailIntake(db as never, payment({ idempotency_key: "pay-key" }));
    const writes = db.writes.length;
    const again = await dispatchEmailIntake(db as never, payment({ message_id: "pay-msg-9", idempotency_key: "pay-key" }));
    expect(again).toMatchObject({ status: 200, body: { reused: true, payment: { external_id: "acct_123:pi_123" } } });
    expect(db.tables.crm_quote_bookkeeping_payments).toHaveLength(1);
    expect(db.writes).toHaveLength(writes);
    const conflict = await dispatchEmailIntake(db as never, payment({ message_id: "pay-msg-10" }, { amount: 50 }));
    expect(conflict).toMatchObject({ status: 409 });
    expect(db.tables.crm_quote_bookkeeping_payments).toHaveLength(1);
  });

  it("treats an existing Zelle hub receipt with the same reference as the same payment", async () => {
    const reference = "Confirm 42";
    const db = memory(seed({
      crm_quote_bookkeeping_payments: [{
        id: "77777777-7777-4777-8777-777777777777",
        quote_id: QUOTE,
        job_id: JOB,
        amount: 80,
        paid_at: "2026-10-02",
        payment_type: "zelle",
        payment_label: "Deposit",
        external_source: "payment_hub_zelle",
        external_id: zelleHubExternalId(reference),
        meta: {}
      }]
    }));
    const result = await dispatchEmailIntake(db as never, payment({ message_id: "zelle-1" }, {
      processor: "zelle",
      reference,
      amount: 80,
      paid_at: "2026-10-02",
      purpose: "deposit",
      stripe_account_id: undefined
    }));
    expect(zelleHubExternalId(reference)).toBe(createHash("sha256").update(JSON.stringify(["zelle", reference.toLowerCase()])).digest("hex"));
    expect(result).toMatchObject({ status: 200, body: { reused: true, payment: { id: "77777777-7777-4777-8777-777777777777" } } });
    expect(db.tables.crm_quote_bookkeeping_payments).toHaveLength(1);
  });

  it("supports dry_run and returns 422 for an invalid payment", async () => {
    const db = memory();
    const preview = await dispatchEmailIntake(db as never, payment({ dry_run: true }));
    expect(preview).toMatchObject({ status: 200, body: { dry_run: true, would_write: { payment: { external_source: "stripe", external_id: "acct_123:pi_123", amount: 125.5 } } } });
    expect(db.tables.crm_quote_bookkeeping_payments).toEqual([]);
    expect(await dispatchEmailIntake(db as never, payment({}, { stripe_account_id: undefined }))).toMatchObject({ status: 422 });
    expect(await dispatchEmailIntake(db as never, payment({}, { paid_at: "2099-01-01" }))).toMatchObject({ status: 422 });
    expect(db.writes).toEqual([]);
  });

  it("records a Mercury check once and stores the check number in notes", async () => {
    const db = memory();
    const body = payment({ message_id: "check-1" }, {
      processor: "check",
      reference: "txn-mercury-1",
      purpose: "deposit",
      amount: 500,
      paid_at: "2026-11-27",
      stripe_account_id: undefined,
      check_number: "1008",
      counterparty: "Jane Doe"
    });
    const saved = await dispatchEmailIntake(db as never, body);
    expect(saved).toMatchObject({
      status: 200,
      body: {
        reused: false,
        payment: { processor: "check", external_source: "mercury", external_id: "txn-mercury-1", amount: 500 }
      }
    });
    expect(db.tables.crm_quote_bookkeeping_payments).toHaveLength(1);
    expect(db.tables.crm_quote_bookkeeping_payments[0]).toMatchObject({
      payment_type: "check",
      payment_label: "Check deposit",
      external_source: "mercury",
      external_id: "txn-mercury-1",
      amount: 500
    });
    expect(db.tables.crm_quote_bookkeeping_payments[0].notes).toContain("Check number: 1008");
    expect(db.tables.crm_quote_bookkeeping_payments[0].notes).toContain("Counterparty: Jane Doe");
    expect(db.tables.crm_quote_bookkeeping_payments[0].meta.stripe_account_id).toBeUndefined();
    const again = await dispatchEmailIntake(db as never, payment({ message_id: "check-2" }, {
      processor: "check",
      reference: "txn-mercury-1",
      purpose: "deposit",
      amount: 500,
      paid_at: "2026-11-27",
      stripe_account_id: undefined,
      check_number: "1008",
      counterparty: "Jane Doe"
    }));
    expect(again).toMatchObject({ status: 200, body: { reused: true, payment: { external_id: "txn-mercury-1" } } });
    expect(db.tables.crm_quote_bookkeeping_payments).toHaveLength(1);
    const balance = await dispatchEmailIntake(db as never, payment({ message_id: "check-3" }, {
      processor: "check",
      reference: "txn-mercury-2",
      purpose: "balance",
      stripe_account_id: undefined,
      check_number: "1009"
    }));
    expect(balance).toMatchObject({ status: 200, body: { payment: { external_source: "mercury" } } });
    expect(db.tables.crm_quote_bookkeeping_payments[1].payment_label).toBe("Check balance");
    expect(await dispatchEmailIntake(db as never, payment({ message_id: "check-4" }, {
      processor: "check",
      reference: "txn-mercury-3",
      purpose: "progress",
      stripe_account_id: undefined
    }))).toMatchObject({ status: 422, body: { error: "payment.purpose for a check must be deposit, balance, or partial." } });
    expect(await dispatchEmailIntake(db as never, payment({ message_id: "check-full" }, {
      processor: "check",
      reference: "txn-mercury-4",
      purpose: "full",
      stripe_account_id: undefined
    }))).toMatchObject({ status: 422, body: { error: "payment.purpose for a check must be deposit, balance, or partial." } });
    expect(await dispatchEmailIntake(db as never, payment({ message_id: "check-5" }, {
      processor: "stripe",
      check_number: "1008"
    }))).toMatchObject({ status: 422 });
    expect(db.tables.crm_quote_bookkeeping_payments).toHaveLength(2);
    expect(sendSms).not.toHaveBeenCalled();
  });

  it("records a partial Mercury check, replays it, and voids it without texting or changing the quote", async () => {
    const db = memory();
    const body = payment({ message_id: "check-partial" }, {
      processor: "check",
      reference: "txn-mercury-partial",
      purpose: "partial",
      amount: 200,
      paid_at: "2026-11-27",
      stripe_account_id: undefined,
      check_number: "1010",
      counterparty: "Jane Doe"
    });
    const preview = await dispatchEmailIntake(db as never, { ...body, dry_run: true, message_id: "check-partial-dry" });
    expect(preview).toMatchObject({
      status: 200,
      body: {
        dry_run: true,
        reused: false,
        would_write: {
          payment: {
            payment_type: "check",
            payment_label: "Check partial payment",
            external_source: "mercury",
            external_id: "txn-mercury-partial",
            amount: 200
          }
        }
      }
    });
    expect(db.tables.crm_quote_bookkeeping_payments).toEqual([]);
    const saved = await dispatchEmailIntake(db as never, body);
    expect(saved).toMatchObject({
      status: 200,
      body: {
        reused: false,
        payment: { processor: "check", external_source: "mercury", external_id: "txn-mercury-partial", amount: 200 }
      }
    });
    expect(db.tables.crm_quote_bookkeeping_payments).toHaveLength(1);
    expect(db.tables.crm_quote_bookkeeping_payments[0]).toMatchObject({
      payment_type: "check",
      payment_label: "Check partial payment",
      external_source: "mercury",
      external_id: "txn-mercury-partial",
      amount: 200,
      meta: { purpose: "partial", mercury_transaction_id: "txn-mercury-partial", check_number: "1010" }
    });
    expect(db.tables.crm_quotes[0].status).toBe("sold");
    expect(db.writes.every((write) => write.table === "crm_quote_bookkeeping_payments" || write.table === "crm_activity_events")).toBe(true);
    const again = await dispatchEmailIntake(db as never, payment({ message_id: "check-partial-replay", idempotency_key: "partial-key" }, {
      processor: "check",
      reference: "txn-mercury-partial",
      purpose: "partial",
      amount: 200,
      paid_at: "2026-11-27",
      stripe_account_id: undefined,
      check_number: "1010",
      counterparty: "Jane Doe"
    }));
    expect(again).toMatchObject({ status: 200, body: { reused: true, payment: { external_id: "txn-mercury-partial" } } });
    expect(db.tables.crm_quote_bookkeeping_payments).toHaveLength(1);
    const conflict = await dispatchEmailIntake(db as never, payment({ message_id: "check-partial-conflict" }, {
      processor: "check",
      reference: "txn-mercury-partial",
      purpose: "partial",
      amount: 150,
      paid_at: "2026-11-27",
      stripe_account_id: undefined
    }));
    expect(conflict).toMatchObject({ status: 409 });
    expect(db.tables.crm_quote_bookkeeping_payments[0].amount).toBe(200);
    expect(db.tables.crm_quote_bookkeeping_payments[0].payment_label).toBe("Check partial payment");
    const paymentId = String(db.tables.crm_quote_bookkeeping_payments[0].id);
    expect(saved).toMatchObject({ body: { payment: { id: paymentId } } });
    const voided = await dispatchEmailIntake(db as never, {
      type: "PAYMENT_VOID",
      message_id: "void-partial",
      quote_id: QUOTE,
      payment_id: paymentId,
      reason: "Recorded without bank evidence"
    });
    expect(voided).toMatchObject({
      status: 200,
      body: { type: "PAYMENT_VOID", reused: false, payment: { id: paymentId, amount: 0, payment_label: "Check partial payment VOIDED" } }
    });
    expect(db.tables.crm_quote_bookkeeping_payments).toHaveLength(1);
    expect(db.tables.crm_quote_bookkeeping_payments[0]).toMatchObject({
      id: paymentId,
      amount: 0,
      payment_type: "check",
      payment_label: "Check partial payment VOIDED",
      external_source: "mercury",
      external_id: "txn-mercury-partial"
    });
    expect(db.writes.some((write) => write.op === "delete")).toBe(false);
    const voidReplay = await dispatchEmailIntake(db as never, {
      type: "PAYMENT_VOID",
      message_id: "void-partial-replay",
      quote_id: QUOTE,
      payment_id: paymentId,
      reason: "Recorded without bank evidence"
    });
    expect(voidReplay).toMatchObject({ status: 200, body: { reused: true, payment: { amount: 0, payment_label: "Check partial payment VOIDED" } } });
    expect(db.tables.crm_quote_bookkeeping_payments).toHaveLength(1);
    expect(db.tables.crm_quotes[0].status).toBe("sold");
    expect(sendSms).not.toHaveBeenCalled();
  });

  it("rejects partial for stripe, square, and zelle and still labels their other purposes", async () => {
    const db = memory();
    for (const processor of ["stripe", "square", "zelle"] as const) {
      const rejected = await dispatchEmailIntake(db as never, payment({ message_id: `${processor}-partial` }, {
        processor,
        reference: `${processor}-partial`,
        purpose: "partial",
        stripe_account_id: processor === "stripe" ? "acct_123" : undefined
      }));
      expect(rejected).toMatchObject({ status: 422, body: { error: "payment.purpose partial is only used for a check." } });
    }
    const square = await dispatchEmailIntake(db as never, payment({ message_id: "square-progress" }, {
      processor: "square",
      reference: "sq_progress",
      purpose: "progress",
      stripe_account_id: undefined
    }));
    expect(square).toMatchObject({ status: 200, body: { payment: { external_source: "square", external_id: "sq_progress" } } });
    expect(db.tables.crm_quote_bookkeeping_payments.map((row) => row.payment_label)).toEqual(["Balance payment"]);
    expect(await dispatchEmailIntake(db as never, payment({ message_id: "unknown-purpose" }, { purpose: "installment" }))).toMatchObject({
      status: 422,
      body: { error: "payment.purpose must be deposit, balance, progress, full, or partial." }
    });
    expect(db.tables.crm_quotes[0].status).toBe("sold");
    expect(sendSms).not.toHaveBeenCalled();
  });

  it("returns 409 when more than one quote uses the 805 job number", async () => {
    const db = memory(seed({
      crm_quotes: [quote(QUOTE, JOB, "805-1001"), quote(OTHER, OTHER_JOB, "805-1001")]
    }));
    expect(await dispatchEmailIntake(db as never, payment({ quote_id: undefined }))).toMatchObject({ status: 409 });
    expect(db.tables.crm_quote_bookkeeping_payments).toEqual([]);
  });
});

function intakeJob(overrides: Partial<IntakeJob> = {}): IntakeJob {
  return {
    quoteId: QUOTE,
    jobId: JOB,
    quoteNumber: "805-0172",
    sideMark: "Lovelace 805-0172",
    customerName: "Ada Lovelace",
    quoteTotal: 1000,
    soldAt: "2026-06-01T00:00:00.000Z",
    quoteStatus: "sold",
    jobStatus: "sold",
    orderedAt: null,
    receivedAt: null,
    manufacturerName: null,
    manufacturerOrderRef: null,
    materialsCost: 300,
    quoteMeta: {},
    jobMeta: {},
    bookkeeping: null,
    vendorDrafts: [],
    shippingNotices: [],
    orderCogsEmails: [],
    ...overrides
  };
}

function intakeStore(jobs: IntakeJob[]) {
  const events: Array<{ messageId: string; httpStatus: number; result: Record<string, unknown> }> = [];
  const store: EmailIntakeStore = {
    async findEvent(messageId) {
      return events.find((event) => event.messageId === messageId) ?? null;
    },
    async insertEvent(row) {
      const existing = events.find((event) => event.messageId === row.messageId);
      if (existing) return { inserted: false, existing };
      const saved = { messageId: row.messageId, httpStatus: row.httpStatus, result: row.result };
      events.push(saved);
      return { inserted: true };
    },
    async findByJobNumber(jobNumber) {
      return jobs.filter((item) => quoteMatchesJobNumber(item, jobNumber));
    },
    async findByQuoteId(quoteId) {
      return jobs.find((item) => item.quoteId === quoteId) ?? null;
    },
    async apply() {
      throw new Error("INSTALL_INVOICE and PAYMENT must not use the generic intake writer.");
    }
  };
  return { store, events };
}

function intakeRequest(body: unknown) {
  return new NextRequest("https://www.805shutters.com/api/crm/email-intake/", {
    method: "POST",
    headers: { authorization: "Bearer intake-token", "content-type": "application/json" },
    body: JSON.stringify(body)
  });
}

describe("email intake endpoint", () => {
  it("records an installation invoice through the intake route and replays the message as 409", async () => {
    const db = memory(seed({ crm_quotes: [quote(QUOTE, JOB, "805-0172")] }));
    const { store, events } = intakeStore([intakeJob()]);
    const deps = { now: () => new Date("2026-11-28T16:00:00.000Z"), env: { EMAIL_INTAKE_BOT_TOKEN: "intake-token" }, store, client: db as never };
    const body = { type: "INSTALL_INVOICE", message_id: "inv-1", job_number: "805-0172", invoice: { invoice_number: "INV-12", amount: 350 } };
    const saved = await handleEmailIntake(intakeRequest(body), deps);
    expect(saved.status).toBe(200);
    expect(await saved.json()).toMatchObject({ type: "INSTALL_INVOICE", applied: true, invoice: { amount: 350, invoice_number: "INV-12" } });
    expect(ledgerOf(db).installation_invoice_amount).toBe(350);
    expect(db.tables.crm_quotes[0].status).toBe("sold");
    const replay = await handleEmailIntake(intakeRequest(body), deps);
    expect(replay.status).toBe(409);
    expect(events).toHaveLength(1);
    expect(db.writes.filter((write) => write.table === "crm_quote_bookkeeping_entries")).toHaveLength(1);
  });

  it("dry-runs an invoice, rejects a bad amount with 422, and returns 409 when the job number is ambiguous", async () => {
    const db = memory(seed({ crm_quotes: [quote(QUOTE, JOB, "805-0172")] }));
    const { store, events } = intakeStore([intakeJob()]);
    const deps = { now: () => new Date("2026-11-28T16:00:00.000Z"), env: { EMAIL_INTAKE_BOT_TOKEN: "intake-token" }, store, client: db as never };
    const preview = await handleEmailIntake(intakeRequest({
      type: "INSTALL_INVOICE",
      message_id: "inv-dry",
      job_number: "805-0172",
      dry_run: true,
      invoice: { invoice_number: "INV-12", amount: 350 }
    }), deps);
    expect(preview.status).toBe(200);
    expect(await preview.json()).toMatchObject({ dry_run: true, applied: false });
    expect(db.writes).toEqual([]);
    expect(events).toEqual([]);
    const invalid = await handleEmailIntake(intakeRequest({
      type: "INSTALL_INVOICE",
      message_id: "inv-bad",
      job_number: "805-0172",
      invoice: { invoice_number: "INV-12", amount: 10.555 }
    }), deps);
    expect(invalid.status).toBe(422);
    const ambiguous = intakeStore([intakeJob(), intakeJob({ quoteId: OTHER, jobId: OTHER_JOB, sideMark: "Hopper 805-0172" })]);
    const conflict = await handleEmailIntake(intakeRequest({
      type: "INSTALL_INVOICE",
      message_id: "inv-ambiguous",
      job_number: "805-0172",
      invoice: { invoice_number: "INV-12", amount: 350 }
    }), { ...deps, store: ambiguous.store });
    expect(conflict.status).toBe(409);
    expect(db.writes).toEqual([]);
  });

  it("records a payment and dedupes the processor reference", async () => {
    const db = memory(seed({ crm_quotes: [quote(QUOTE, JOB, "805-0172")] }));
    const { store } = intakeStore([intakeJob()]);
    const deps = { now: () => new Date("2026-11-28T16:00:00.000Z"), env: { EMAIL_INTAKE_BOT_TOKEN: "intake-token" }, store, client: db as never };
    const paymentBody = {
      processor: "square",
      reference: "sq_1",
      amount: 40,
      paid_at: "2026-11-01",
      purpose: "balance"
    };
    const saved = await handleEmailIntake(intakeRequest({ type: "PAYMENT", message_id: "pay-1", quote_id: QUOTE, payment: paymentBody }), deps);
    expect(saved.status).toBe(200);
    expect(await saved.json()).toMatchObject({ payment: { external_source: "square", external_id: "sq_1" }, applied: true });
    expect(db.tables.crm_quotes[0].status).toBe("sold");
    const duplicate = await handleEmailIntake(intakeRequest({ type: "PAYMENT", message_id: "pay-2", quote_id: QUOTE, payment: { ...paymentBody, amount: 41 } }), deps);
    expect(duplicate.status).toBe(409);
    expect(db.tables.crm_quote_bookkeeping_payments).toHaveLength(1);
    const same = await handleEmailIntake(intakeRequest({ type: "PAYMENT", message_id: "pay-3", quote_id: QUOTE, payment: paymentBody }), deps);
    expect(same.status).toBe(200);
    expect(await same.json()).toMatchObject({ reused: true, applied: false });
    expect(db.tables.crm_quote_bookkeeping_payments).toHaveLength(1);
  });

  it("voids a recorded check through the intake route without deleting it or texting", async () => {
    const paymentId = "88888888-8888-4888-8888-888888888888";
    const db = memory(seed({
      crm_quotes: [quote(QUOTE, JOB, "805-0172")],
      crm_quote_bookkeeping_payments: [{
        id: paymentId,
        quote_id: QUOTE,
        job_id: JOB,
        amount: 500,
        payment_type: "check",
        payment_label: "Check deposit",
        notes: "Check number: 1008",
        external_source: "mercury",
        external_id: "txn-1",
        meta: {}
      }]
    }));
    const { store } = intakeStore([intakeJob()]);
    const deps = { now: () => new Date("2026-11-28T16:00:00.000Z"), env: { EMAIL_INTAKE_BOT_TOKEN: "intake-token" }, store, client: db as never };
    const saved = await handleEmailIntake(intakeRequest({
      type: "PAYMENT_VOID",
      message_id: "void-route-1",
      quote_id: QUOTE,
      payment_id: paymentId,
      reason: "Recorded without bank evidence"
    }), deps);
    expect(saved.status).toBe(200);
    expect(await saved.json()).toMatchObject({
      type: "PAYMENT_VOID",
      applied: true,
      reused: false,
      payment: { id: paymentId, amount: 0, payment_label: "Check deposit VOIDED" }
    });
    expect(db.tables.crm_quote_bookkeeping_payments).toHaveLength(1);
    expect(db.tables.crm_quote_bookkeeping_payments[0].amount).toBe(0);
    expect(db.tables.crm_quote_bookkeeping_payments[0].notes).toContain("VOIDED by 805-financial-email-intake");
    expect(sendSms).not.toHaveBeenCalled();
  });
});

describe("PAYMENT_VOID", () => {
  const paymentId = "88888888-8888-4888-8888-888888888888";

  function withCheck(amount = 500) {
    return memory(seed({
      crm_quote_bookkeeping_payments: [{
        id: paymentId,
        quote_id: QUOTE,
        job_id: JOB,
        amount,
        paid_at: "2026-11-27",
        payment_type: "check",
        payment_label: "Check deposit",
        notes: "Check number: 1008",
        external_source: "mercury",
        external_id: "txn-mercury-1",
        meta: { check_number: "1008" }
      }]
    }));
  }

  function voidBody(overrides: Row = {}) {
    return {
      type: "PAYMENT_VOID",
      message_id: "void-1",
      quote_id: QUOTE,
      payment_id: paymentId,
      reason: "Recorded without bank evidence",
      ...overrides
    };
  }

  it("zeros the payment, keeps the row, and records who, why, and when", async () => {
    const db = withCheck();
    const result = await dispatchEmailIntake(db as never, voidBody());
    expect(result).toMatchObject({
      status: 200,
      body: { type: "PAYMENT_VOID", reused: false, payment: { id: paymentId, amount: 0, payment_label: "Check deposit VOIDED" } }
    });
    expect(db.tables.crm_quote_bookkeeping_payments).toHaveLength(1);
    const row = db.tables.crm_quote_bookkeeping_payments[0];
    expect(row.amount).toBe(0);
    expect(row.payment_label).toBe("Check deposit VOIDED");
    expect(row.notes).toContain("Check number: 1008");
    expect(row.notes).toMatch(/VOIDED by 805-financial-email-intake at .+ Reason: Recorded without bank evidence/);
    expect(row.meta).toMatchObject({ voided_by: "805-financial-email-intake", void_reason: "Recorded without bank evidence" });
    expect(db.tables.crm_activity_events[0]).toMatchObject({
      action: "email_intake.payment_voided",
      actor_email: "805-financial-email-intake",
      after_data: { who: "805-financial-email-intake", why: "Recorded without bank evidence", amount: 0 }
    });
    expect(db.writes.some((write) => write.op === "delete")).toBe(false);
    const notes = row.notes;
    const again = await dispatchEmailIntake(db as never, voidBody({ message_id: "void-2" }));
    expect(again).toMatchObject({ status: 200, body: { reused: true, payment: { amount: 0 } } });
    expect(db.tables.crm_quote_bookkeeping_payments).toHaveLength(1);
    expect(db.tables.crm_quote_bookkeeping_payments[0].notes).toBe(notes);
    expect(sendSms).not.toHaveBeenCalled();
  });

  it("previews a void and rejects a missing or foreign payment", async () => {
    const db = withCheck();
    const preview = await dispatchEmailIntake(db as never, voidBody({ dry_run: true }));
    expect(preview).toMatchObject({ status: 200, body: { dry_run: true, reused: false, would_write: { payment: { amount: 0, payment_label: "Check deposit VOIDED" } } } });
    expect(db.tables.crm_quote_bookkeeping_payments[0].amount).toBe(500);
    expect(await dispatchEmailIntake(db as never, voidBody({ payment_id: "99999999-9999-4999-8999-999999999999" }))).toMatchObject({ status: 422 });
    expect(await dispatchEmailIntake(db as never, voidBody({ payment_id: "not-a-uuid" }))).toMatchObject({ status: 422 });
    const foreign = withCheck();
    foreign.tables.crm_quote_bookkeeping_payments[0].quote_id = OTHER;
    expect(await dispatchEmailIntake(foreign as never, voidBody())).toMatchObject({ status: 409 });
    expect(foreign.tables.crm_quote_bookkeeping_payments[0].amount).toBe(500);
    expect(sendSms).not.toHaveBeenCalled();
  });
});

describe("email intake dispatcher", () => {
  it("leaves other intake types alone and keeps the installation invoice route", async () => {
    const db = memory();
    expect(await dispatchEmailIntake(db as never, { type: "ORDER_CONFIRMED", message_id: "other" })).toBeNull();
    expect(await dispatchEmailIntake(db as never, { type: "SHIPPED" })).toBeNull();
    expect(await dispatchEmailIntake(db as never, { message_id: "missing-type" })).toMatchObject({ status: 422 });
    expect(db.writes).toEqual([]);

    const vercel = readFileSync(join(process.cwd(), "vercel.json"), "utf8");
    const cron = readFileSync(join(process.cwd(), "src/app/api/cron/installation-invoices/route.ts"), "utf8");
    expect(vercel).not.toContain('"/api/cron/installation-invoices/"');
    expect(cron).toContain("processInstallationInvoiceInbox");

    const dropped = ["create_quote_v2_draft", "allocate_805_quote_id", "quote_side_mark", "mutate_quote_v2_structure", "set_sales_quote_line_price", "set_quote_live_margin", "grant ", "revoke "];
    const sources = readdirSync(join(process.cwd(), "src/lib/crm/email-intake")).filter((name) => name.endsWith(".ts") && !name.endsWith(".test.ts"));
    for (const name of sources) {
      const source = readFileSync(join(process.cwd(), "src/lib/crm/email-intake", name), "utf8").toLowerCase();
      for (const term of dropped) expect(source, name).not.toContain(term);
    }
  });
});
