import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { FETCH_READ_COLUMNS } from "@/lib/crm/bot-single-writers";
import { EMAIL_INTAKE_TYPES } from "@/lib/crm/email-intake";
import { parseQuoteBuildV1 } from "@/lib/crm/quote-build-v1";
import {
  cfoLedgerRequestSchema,
  cfoLedgerResponseSchema,
  CONTRACT_SCHEMA_NAMES,
  crmWriterInvoiceResponseSchema,
  crmWriterOperationalResponseSchema,
  crmWriterPaymentResponseSchema,
  crmWriterPaymentVoidResponseSchema,
  crmWriterRequestSchema,
  crmWriterResponseSchema,
  crmWriterTypesCoverIntake,
  fetchRequestSchema,
  fetchResponseSchema,
  quoteBuildShippingSchema,
  quoteBuilderDraftRequestSchema,
  quoteBuilderDraftResponseSchema,
  specialistEmptyEventSchema,
  staffAlertRequestSchema,
  staffAlertResponseSchema,
} from "./index";

const ID = "11111111-1111-4111-8111-111111111111";
const JOB = "22222222-2222-4222-8222-222222222222";
const WHEN = "2026-11-28T20:00:00.000Z";

const readBack = {
  ready: true,
  phase: "ready" as const,
  summary: "Onyx Shutters",
  fields: [],
  multiplier: "2",
  nextField: null,
};

const shipping = { amount: "20.00", manufacturer: "Onyx", basis: "per_line" as const, lineCount: 2 };
const shutterLines = [
  { productType: "Shutters", manufacturer: "Onyx", merchandise: "400.00" },
  { productType: "Shutters", manufacturer: "Onyx", merchandise: "250.00" },
];

const draftRequest = {
  manufacturer: "Onyx",
  category: "Shutters",
  customer: { name: "Ada Lovelace", confirmNewCustomer: true },
  schema: "quote-build-v1" as const,
  lines: shutterLines,
  shipping,
};

const intake = {
  message_id: "msg-1",
  type: "ORDER_CONFIRMED" as const,
  job_number: "805-0172",
  manufacturer: "Norman",
  order_ref: "PO-100",
  dates: { ordered_at: "2026-11-20T15:00:00.000Z" },
};

const alert = {
  customer: "Ada Lovelace",
  job_number: "805-A2K",
  missing: ["specialist result"],
  from_bot: "quote-bot",
  event_type: "specialist empty" as const,
};

function jobRow() {
  const row: Record<string, string | null> = {};
  for (const column of FETCH_READ_COLUMNS.crm_jobs.columns.split(",")) {
    row[column.trim()] = column.trim() === "id" ? ID : null;
  }
  return row;
}

function ledgerSold() {
  return {
    event_type: "quote_sold" as const,
    occurred_at: WHEN,
    quote_id: ID,
    job_id: JOB,
    quote_number: "805-A2K",
    customer_name: "Ada Lovelace",
    amount: 1800,
    amount_kind: "quote_total" as const,
    quote_total: 1800,
    balance_due: 900,
    payment_row_id: null,
    external_source: null,
    label: "sold",
    payment_type: null,
    stripe: null,
  };
}

describe("805 bot contracts", () => {
  it("keeps the Writer response types aligned with email intake", () => {
    expect(crmWriterTypesCoverIntake()).toBe(true);
    expect(EMAIL_INTAKE_TYPES).toHaveLength(11);
  });

  it("parses quote-build-v1 shipping through the existing parser", () => {
    const parsed = quoteBuildShippingSchema.parse(shipping);
    expect(parsed).toEqual(parseQuoteBuildV1({ shipping }).shipping);
    expect(quoteBuildShippingSchema.safeParse({ ...shipping, basis: "flat" }).success).toBe(false);
    expect(quoteBuildShippingSchema.safeParse(null).success).toBe(false);
  });

  it("parses and rejects Fetch", () => {
    expect(fetchRequestSchema.parse({ table: "crm_jobs", id: ID })).toEqual({ table: "crm_jobs", id: ID });
    expect(fetchRequestSchema.safeParse({ table: "crm_jobs", id: ID, job_id: JOB }).success).toBe(false);
    expect(fetchRequestSchema.safeParse({ table: "crm_calendar_events", id: ID, job_id: JOB }).success).toBe(false);
    expect(fetchRequestSchema.safeParse({ table: "crm_quotes" }).success).toBe(false);
    expect(fetchRequestSchema.safeParse({ table: "crm_customers", id: ID }).success).toBe(false);
    const rows = fetchResponseSchema.parse({ table: "crm_jobs", rows: [jobRow()] });
    expect(rows.table).toBe("crm_jobs");
    expect(fetchResponseSchema.safeParse({ table: "crm_jobs", rows: [{ ...jobRow(), share_token: "secret" }] }).success).toBe(false);
  });

  it("parses and rejects CRM Writer intake", () => {
    expect(crmWriterRequestSchema.parse(intake).type).toBe("ORDER_CONFIRMED");
    expect(crmWriterRequestSchema.parse({ ...intake, job_number: "805-a2k" }).jobNumber).toBe("805-A2K");
    expect(crmWriterRequestSchema.safeParse({ ...intake, message_id: "" }).success).toBe(false);
    expect(crmWriterRequestSchema.safeParse({ ...intake, type: "SEND_QUOTE" }).success).toBe(false);
    expect(crmWriterRequestSchema.safeParse({ ...intake, job_number: "805-TEST" }).success).toBe(false);
    expect(crmWriterRequestSchema.safeParse({
      message_id: "pay-1",
      type: "PAYMENT",
      job_number: "805-0172",
    }).success).toBe(false);

    const operational = {
      applied: true,
      type: "ORDER_CONFIRMED" as const,
      message_id: "msg-1",
      quote_id: ID,
      job_id: JOB,
      job_number: "805-0172",
      manufacturer: "Norman",
      order_ref: "PO-100",
      reason: null,
      writes: [{ table: "crm_jobs", action: "update" as const, key: { id: JOB }, columns: { status: "ordered" } }],
    };
    expect(crmWriterOperationalResponseSchema.parse(operational).applied).toBe(true);
    expect(crmWriterResponseSchema.parse(operational).type).toBe("ORDER_CONFIRMED");
    expect(crmWriterOperationalResponseSchema.safeParse({ ...operational, sent: true }).success).toBe(false);

    const payment = {
      type: "PAYMENT" as const,
      dry_run: false,
      reused: false,
      applied: true,
      message_id: "pay-1",
      quote_id: ID,
      job_id: JOB,
      job_number: "805-0172",
      payment: {
        id: ID,
        processor: "zelle" as const,
        reference: "zelle-1",
        amount: 500,
        paid_at: "2026-11-20",
        external_source: "zelle" as const,
        external_id: "zelle-1",
      },
    };
    expect(crmWriterPaymentResponseSchema.parse(payment).payment.processor).toBe("zelle");
    expect(crmWriterPaymentResponseSchema.safeParse({ ...payment, charge: true }).success).toBe(false);
    const check = {
      ...payment,
      message_id: "check-1",
      payment: { ...payment.payment, processor: "check" as const, external_source: "mercury" as const, external_id: "txn-1", reference: "txn-1" },
    };
    expect(crmWriterPaymentResponseSchema.parse(check).payment.external_source).toBe("mercury");
    const voided = {
      type: "PAYMENT_VOID" as const,
      dry_run: false,
      reused: false,
      applied: true,
      message_id: "void-1",
      quote_id: ID,
      job_id: JOB,
      job_number: "805-0172",
      payment: { id: ID, amount: 0 as const, payment_label: "Check deposit VOIDED" },
    };
    expect(crmWriterPaymentVoidResponseSchema.parse(voided).payment.amount).toBe(0);
    expect(crmWriterResponseSchema.parse(voided).type).toBe("PAYMENT_VOID");
    expect(crmWriterPaymentVoidResponseSchema.safeParse({ ...voided, payment: { ...voided.payment, amount: 10 } }).success).toBe(false);
    expect(crmWriterRequestSchema.parse({
      message_id: "void-1",
      type: "PAYMENT_VOID",
      quote_id: ID,
      payment_id: ID,
      reason: "Recorded without bank evidence",
    }).type).toBe("PAYMENT_VOID");

    const invoice = {
      type: "INSTALL_INVOICE" as const,
      dry_run: true,
      reused: false,
      applied: false,
      message_id: "inv-1",
      quote_id: ID,
      job_id: JOB,
      job_number: "805-0172",
      invoice: {
        message_id: "inv-1",
        document_id: "doc-1",
        invoice_number: "INV-1",
        amount: 200,
        bookkeeping_entry_id: null,
      },
    };
    expect(crmWriterInvoiceResponseSchema.parse(invoice).dry_run).toBe(true);
    expect(crmWriterInvoiceResponseSchema.safeParse({ ...invoice, invoice: { ...invoice.invoice, amount: 0 } }).success).toBe(false);
  });

  it("parses and rejects a Quote Builder draft", () => {
    const parsed = quoteBuilderDraftRequestSchema.parse(draftRequest);
    expect(parsed.shipping?.schema).toBe("quote-build-v1");
    expect(parsed.shipping?.amount).toBe("20.00");
    expect(quoteBuilderDraftRequestSchema.safeParse({ ...draftRequest, shipping: { ...shipping, basis: "flat" } }).success).toBe(false);
    expect(quoteBuilderDraftRequestSchema.safeParse({
      ...draftRequest,
      manufacturer: "Norman",
      category: "roller",
      lines: [{ productType: "Honeycomb Shades", manufacturer: "Norman", merchandise: "200.00", quantity: 1 }],
      shipping: { amount: "20.00", manufacturer: "Norman", basis: "per_line", lineCount: 1 },
    }).success).toBe(false);
    expect(quoteBuilderDraftRequestSchema.safeParse({ ...draftRequest, send: true }).success).toBe(false);
    expect(quoteBuilderDraftRequestSchema.safeParse({ ...draftRequest, customer: {} }).success).toBe(false);

    const saved = {
      saved: true as const,
      reason: null,
      message: "Draft quote saved.",
      candidates: [],
      readBack,
      sent: false as const,
      quote: { id: ID, quoteNumber: "805-A2K", status: "draft" as const, sent: false as const },
    };
    expect(quoteBuilderDraftResponseSchema.parse(saved).quote?.status).toBe("draft");
    expect(quoteBuilderDraftResponseSchema.safeParse({
      ...saved,
      quote: { ...saved.quote, status: "sent", sent: true },
      sent: true,
    }).success).toBe(false);
    expect(quoteBuilderDraftResponseSchema.parse({
      saved: false,
      reason: "customer_name_required",
      message: "Customer name is required.",
      candidates: [],
      readBack,
      sent: false,
      quote: null,
    }).saved).toBe(false);
  });

  it("parses and rejects CFO ledger events", () => {
    expect(cfoLedgerRequestSchema.parse(ledgerSold()).event_type).toBe("quote_sold");
    expect(cfoLedgerRequestSchema.safeParse({ ...ledgerSold(), amount_kind: "payment_amount" }).success).toBe(false);
    expect(cfoLedgerRequestSchema.safeParse({ ...ledgerSold(), customer_phone: "+15555550100" }).success).toBe(false);
    expect(cfoLedgerRequestSchema.safeParse({ ...ledgerSold(), event_type: "refund" }).success).toBe(false);
    const closed = { ...ledgerSold(), event_type: "payment_closed" as const, amount_kind: "balance_due" as const, label: "payment_closed" };
    expect(cfoLedgerRequestSchema.parse(closed).amount_kind).toBe("balance_due");
    expect(cfoLedgerResponseSchema.parse({ received: true, event_type: "quote_sold" }).received).toBe(true);
    expect(cfoLedgerResponseSchema.safeParse({ received: true, event_type: "quote_sold", transfer: "100.00" }).success).toBe(false);
  });

  it("parses and rejects staff alerts", () => {
    expect(staffAlertRequestSchema.parse(alert).event_type).toBe("specialist empty");
    expect(staffAlertRequestSchema.safeParse({ ...alert, event_type: "quote_sold" }).success).toBe(false);
    expect(staffAlertRequestSchema.safeParse({ ...alert, missing: [] }).success).toBe(false);
    expect(staffAlertRequestSchema.parse({ ...alert, customer: " " }).customer).toBe("805-A2K");
    expect(staffAlertRequestSchema.safeParse({ ...alert, event_type: "measure_needed", customer: " " }).success).toBe(false);
    const id = ID;
    const sent = staffAlertResponseSchema.parse({ status: "sent", id, sids: ["SM1", "SM2"] });
    expect(sent.status === "sent" ? sent.sids : []).toHaveLength(2);
    expect(staffAlertResponseSchema.parse({ status: "held", id, deliver_at: WHEN }).status).toBe("held");
    expect(staffAlertResponseSchema.parse({ status: "deduped", id }).status).toBe("deduped");
    expect(staffAlertResponseSchema.parse({ status: "rejected", id, error: "Sale and contract-signing events are not texted." }).status).toBe("rejected");
    expect(staffAlertResponseSchema.safeParse({ status: "sent", id }).success).toBe(false);
    expect(staffAlertResponseSchema.safeParse({ status: "sent", id, sids: ["SM1"], to: "customer" }).success).toBe(false);
  });

  it("parses and rejects an empty specialist event", () => {
    expect(specialistEmptyEventSchema.parse(alert).event_type).toBe("specialist empty");
    expect(specialistEmptyEventSchema.parse({ ...alert, event_type: "specialist no result" }).event_type).toBe("specialist no result");
    expect(specialistEmptyEventSchema.safeParse({ ...alert, event_type: "specialist_empty" }).success).toBe(false);
    expect(specialistEmptyEventSchema.safeParse({ ...alert, event_type: "quote_sold" }).success).toBe(false);
  });
});

describe("architecture doc", () => {
  const docs = readFileSync("docs/bots/architecture.md", "utf8");

  it("names every contract", () => {
    for (const name of CONTRACT_SCHEMA_NAMES) {
      expect(docs, name).toContain(name);
    }
  });

  it("uses the go-live specialist empty wording", () => {
    expect(docs).toContain("specialist empty");
    expect(docs).toContain("specialist no result");
    expect(docs).not.toContain("specialist_empty");
  });

  it("is not imported by a live route", () => {
    const files: string[] = [];
    const walk = (dir: string) => {
      for (const name of readdirSync(dir)) {
        const path = join(dir, name);
        if (statSync(path).isDirectory()) walk(path);
        else if (path.endsWith(".ts") || path.endsWith(".tsx")) files.push(path);
      }
    };
    walk("src/app");
    const hits = files.filter((path) => readFileSync(path, "utf8").includes("lib/bots/contracts"));
    expect(hits).toEqual([]);
  });
});
