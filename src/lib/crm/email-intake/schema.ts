import { IntakeError } from "./errors";

const UUID = /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i;

const SHARED_INTAKE_FIELDS = [
  "manufacturer",
  "order_ref",
  "cogs",
  "carrier",
  "tracking",
  "thread_id",
  "summary",
  "dates"
] as const;

export const INSTALL_INVOICE_FIELDS = [
  "type",
  "message_id",
  "idempotency_key",
  "dry_run",
  "quote_id",
  "job_number",
  "invoice",
  ...SHARED_INTAKE_FIELDS
] as const;

export const INSTALL_INVOICE_INVOICE_FIELDS = [
  "invoice_number",
  "amount",
  "customer_name",
  "document_id",
  "thread_id",
  "mailbox",
  "subject",
  "from_email",
  "to_email",
  "sent_at",
  "snippet"
] as const;

export const PAYMENT_FIELDS = [
  "type",
  "message_id",
  "idempotency_key",
  "dry_run",
  "quote_id",
  "job_number",
  "payment",
  ...SHARED_INTAKE_FIELDS
] as const;

export const PAYMENT_PAYMENT_FIELDS = [
  "processor",
  "reference",
  "amount",
  "paid_at",
  "purpose",
  "stripe_account_id",
  "notes",
  "check_number",
  "counterparty"
] as const;

export const PAYMENT_VOID_FIELDS = [
  "type",
  "message_id",
  "idempotency_key",
  "dry_run",
  "quote_id",
  "job_number",
  "payment_id",
  "reason"
] as const;

export const PAYMENT_PROCESSORS = ["stripe", "square", "zelle", "check"] as const;
export const PAYMENT_PURPOSES = ["deposit", "balance", "progress", "full", "partial"] as const;

export type PaymentProcessor = (typeof PAYMENT_PROCESSORS)[number];
export type PaymentPurpose = (typeof PAYMENT_PURPOSES)[number];

export type InstallInvoicePayload = {
  type: "INSTALL_INVOICE";
  messageId: string;
  idempotencyKey: string;
  dryRun: boolean;
  quoteId: string | null;
  jobNumber: string | null;
  invoice: {
    invoiceNumber: string;
    amount: number;
    customerName: string | null;
    documentId: string;
    threadId: string | null;
    mailbox: string | null;
    subject: string | null;
    fromEmail: string | null;
    toEmail: string | null;
    sentAt: string | null;
    snippet: string | null;
  };
};

export type PaymentPayload = {
  type: "PAYMENT";
  messageId: string;
  idempotencyKey: string;
  dryRun: boolean;
  quoteId: string | null;
  jobNumber: string | null;
  payment: {
    processor: PaymentProcessor;
    reference: string;
    amount: number;
    paidAt: string;
    purpose: PaymentPurpose;
    stripeAccountId: string | null;
    notes: string | null;
    checkNumber: string | null;
    counterparty: string | null;
  };
};

export type PaymentVoidPayload = {
  type: "PAYMENT_VOID";
  messageId: string;
  idempotencyKey: string;
  dryRun: boolean;
  quoteId: string | null;
  jobNumber: string | null;
  paymentId: string;
  reason: string;
};

function record(value: unknown, label: string, allowed: readonly string[]) {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new IntakeError(422, `${label} must be an object.`);
  }
  const extra = Object.keys(value).filter((key) => !allowed.includes(key));
  if (extra.length) throw new IntakeError(422, `${label} has unknown fields: ${extra.join(", ")}.`);
  return value as Record<string, unknown>;
}

function requiredText(value: unknown, label: string, max: number) {
  if (typeof value !== "string") throw new IntakeError(422, `${label} is required.`);
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > max) throw new IntakeError(422, `${label} is required.`);
  return trimmed;
}

function optionalText(value: unknown, label: string, max: number) {
  if (value == null || value === "") return null;
  if (typeof value !== "string") throw new IntakeError(422, `${label} must be text.`);
  const trimmed = value.trim();
  if (!trimmed) return null;
  if (trimmed.length > max) throw new IntakeError(422, `${label} is too long.`);
  return trimmed;
}

function money(value: unknown, label: string) {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0 || value > 9_999_999.99) {
    throw new IntakeError(422, `${label} must be a positive amount.`);
  }
  const cents = Math.round(value * 100);
  if (Math.abs(value * 100 - cents) > 1e-6) {
    throw new IntakeError(422, `${label} must have at most two decimal places.`);
  }
  return cents / 100;
}

function target(body: Record<string, unknown>) {
  const quoteId = optionalText(body.quote_id, "quote_id", 80);
  if (quoteId && !UUID.test(quoteId)) throw new IntakeError(422, "quote_id must be a UUID.");
  const jobNumber = optionalText(body.job_number, "job_number", 80);
  if (!quoteId && !jobNumber) throw new IntakeError(422, "Provide quote_id or the 805 job number.");
  return { quoteId: quoteId ? quoteId.toLowerCase() : null, jobNumber };
}

function envelope(body: Record<string, unknown>) {
  const messageId = requiredText(body.message_id, "message_id", 200);
  const idempotencyKey = optionalText(body.idempotency_key, "idempotency_key", 200) || messageId;
  if (body.dry_run != null && typeof body.dry_run !== "boolean") {
    throw new IntakeError(422, "dry_run must be true or false.");
  }
  return { messageId, idempotencyKey, dryRun: body.dry_run === true, ...target(body) };
}

function sentAt(value: unknown) {
  const text = optionalText(value, "invoice.sent_at", 40);
  if (!text) return null;
  const parsed = Date.parse(text);
  if (!Number.isFinite(parsed)) throw new IntakeError(422, "invoice.sent_at must be a date.");
  return new Date(parsed).toISOString();
}

export function businessDate(value: unknown, label: string) {
  const text = requiredText(value, label, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text) || new Date(`${text}T12:00:00Z`).toISOString().slice(0, 10) !== text) {
    throw new IntakeError(422, `${label} must be a real YYYY-MM-DD date.`);
  }
  const today = new Date().toLocaleDateString("sv-SE", { timeZone: "America/Los_Angeles" });
  if (text > today) throw new IntakeError(422, `${label} cannot be in the future.`);
  return text;
}

export function parseInstallInvoice(input: unknown): InstallInvoicePayload {
  const body = record(input, "INSTALL_INVOICE", INSTALL_INVOICE_FIELDS);
  if (body.type !== "INSTALL_INVOICE") throw new IntakeError(422, "type must be INSTALL_INVOICE.");
  if ("payment" in body) throw new IntakeError(422, "INSTALL_INVOICE cannot include payment.");
  const invoice = record(body.invoice, "invoice", INSTALL_INVOICE_INVOICE_FIELDS);
  const shared = envelope(body);
  const documentId = optionalText(invoice.document_id, "invoice.document_id", 200) || shared.messageId;
  return {
    type: "INSTALL_INVOICE",
    ...shared,
    invoice: {
      invoiceNumber: requiredText(invoice.invoice_number, "invoice.invoice_number", 80),
      amount: money(invoice.amount, "invoice.amount"),
      customerName: optionalText(invoice.customer_name, "invoice.customer_name", 200),
      documentId,
      threadId: optionalText(invoice.thread_id, "invoice.thread_id", 200),
      mailbox: optionalText(invoice.mailbox, "invoice.mailbox", 200),
      subject: optionalText(invoice.subject, "invoice.subject", 300),
      fromEmail: optionalText(invoice.from_email, "invoice.from_email", 200),
      toEmail: optionalText(invoice.to_email, "invoice.to_email", 200),
      sentAt: sentAt(invoice.sent_at),
      snippet: optionalText(invoice.snippet, "invoice.snippet", 500)
    }
  };
}

export function parsePayment(input: unknown): PaymentPayload {
  const body = record(input, "PAYMENT", PAYMENT_FIELDS);
  if (body.type !== "PAYMENT") throw new IntakeError(422, "type must be PAYMENT.");
  const payment = record(body.payment, "payment", PAYMENT_PAYMENT_FIELDS);
  const processor = requiredText(payment.processor, "payment.processor", 20);
  if (!(PAYMENT_PROCESSORS as readonly string[]).includes(processor)) {
    throw new IntakeError(422, "payment.processor must be stripe, square, zelle, or check.");
  }
  const purpose = requiredText(payment.purpose, "payment.purpose", 20);
  if (!(PAYMENT_PURPOSES as readonly string[]).includes(purpose)) {
    throw new IntakeError(422, "payment.purpose must be deposit, balance, progress, full, or partial.");
  }
  if (processor === "check" && purpose !== "deposit" && purpose !== "balance" && purpose !== "partial") {
    throw new IntakeError(422, "payment.purpose for a check must be deposit, balance, or partial.");
  }
  if (processor !== "check" && purpose === "partial") {
    throw new IntakeError(422, "payment.purpose partial is only used for a check.");
  }
  const stripeAccountId = optionalText(payment.stripe_account_id, "payment.stripe_account_id", 80);
  if (processor === "stripe" && !stripeAccountId) {
    throw new IntakeError(422, "payment.stripe_account_id is required for a Stripe payment.");
  }
  if (processor !== "stripe" && stripeAccountId) {
    throw new IntakeError(422, "payment.stripe_account_id is only used for Stripe.");
  }
  const checkNumber = optionalText(payment.check_number, "payment.check_number", 40);
  const counterparty = optionalText(payment.counterparty, "payment.counterparty", 200);
  if (processor !== "check" && (checkNumber || counterparty)) {
    throw new IntakeError(422, "payment.check_number and payment.counterparty are only used for a check.");
  }
  return {
    type: "PAYMENT",
    ...envelope(body),
    payment: {
      processor: processor as PaymentProcessor,
      reference: requiredText(payment.reference, "payment.reference", 200),
      amount: money(payment.amount, "payment.amount"),
      paidAt: businessDate(payment.paid_at, "payment.paid_at"),
      purpose: purpose as PaymentPurpose,
      stripeAccountId,
      notes: optionalText(payment.notes, "payment.notes", 2000),
      checkNumber,
      counterparty
    }
  };
}

export function parsePaymentVoid(input: unknown): PaymentVoidPayload {
  const body = record(input, "PAYMENT_VOID", PAYMENT_VOID_FIELDS);
  if (body.type !== "PAYMENT_VOID") throw new IntakeError(422, "type must be PAYMENT_VOID.");
  const paymentId = requiredText(body.payment_id, "payment_id", 80);
  if (!UUID.test(paymentId)) throw new IntakeError(422, "payment_id must be a UUID.");
  return {
    type: "PAYMENT_VOID",
    ...envelope(body),
    paymentId: paymentId.toLowerCase(),
    reason: requiredText(body.reason, "reason", 500)
  };
}
