import { createHash } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { EMAIL_INTAKE_ACTOR } from "./constants";
import { IntakeError } from "./errors";
import { resolveIntakeQuote, type ResolvedIntakeTarget } from "./match";
import { parsePayment, parsePaymentVoid, type PaymentPayload, type PaymentProcessor, type PaymentPurpose, type PaymentVoidPayload } from "./schema";

const PAYMENT_COLUMNS =
  "id,quote_id,job_id,amount,paid_at,payment_type,payment_label,external_source,external_id,meta";

const CLOSED = new Set(["archived", "lost"]);

type PaymentRow = {
  id: string;
  quote_id: string | null;
  job_id: string | null;
  amount: number | string | null;
  paid_at: string | null;
  payment_type: string | null;
  payment_label: string | null;
  external_source: string | null;
  external_id: string | null;
  meta: Record<string, unknown> | null;
};

type QueryResult<T> = { data: T | null; error: { message: string; code?: string } | null };

export function zelleHubExternalId(reference: string) {
  return createHash("sha256").update(JSON.stringify(["zelle", reference.toLowerCase()])).digest("hex");
}

function paymentType(processor: PaymentProcessor) {
  if (processor === "check") return "check";
  return processor === "zelle" ? "zelle" : "credit_card";
}

function paymentLabel(processor: PaymentProcessor, purpose: PaymentPurpose) {
  if (processor === "check") {
    if (purpose === "deposit") return "Check deposit";
    if (purpose === "balance") return "Check balance";
    if (purpose === "partial") return "Check partial payment";
    throw new IntakeError(422, "payment.purpose for a check must be deposit, balance, or partial.");
  }
  if (purpose === "partial") {
    throw new IntakeError(422, "payment.purpose partial is only used for a check.");
  }
  if (processor === "stripe") return purpose === "deposit" ? "Stripe deposit" : "Stripe balance";
  return purpose === "deposit" ? "Deposit" : "Balance payment";
}

function externalIdentity(payment: PaymentPayload["payment"]) {
  if (payment.processor === "stripe") {
    return { externalSource: "stripe", externalId: `${payment.stripeAccountId}:${payment.reference}` };
  }
  if (payment.processor === "square") return { externalSource: "square", externalId: payment.reference };
  if (payment.processor === "check") return { externalSource: "mercury", externalId: payment.reference };
  return { externalSource: "zelle", externalId: payment.reference };
}

function paymentNotes(payment: PaymentPayload["payment"]) {
  if (payment.processor !== "check") return payment.notes;
  const lines = [
    payment.checkNumber ? `Check number: ${payment.checkNumber}` : null,
    payment.counterparty ? `Counterparty: ${payment.counterparty}` : null,
    payment.notes
  ].filter((line): line is string => Boolean(line));
  return lines.length ? lines.join("\n") : null;
}

function agrees(row: PaymentRow, payload: PaymentPayload, quoteId: string, jobId: string) {
  const amount = Math.round(Number(row.amount) * 100);
  const expected = Math.round(payload.payment.amount * 100);
  return amount === expected
    && row.quote_id === quoteId
    && row.job_id === jobId
    && String(row.paid_at || "").slice(0, 10) === payload.payment.paidAt
    && row.payment_type === paymentType(payload.payment.processor);
}

type PaymentLookup = {
  eq(column: string, value: string): PaymentLookup;
  contains(column: string, value: Record<string, string>): PaymentLookup;
  limit(count: number): PromiseLike<QueryResult<PaymentRow[]>>;
};

async function readPayments(db: SupabaseClient, apply: (query: PaymentLookup) => PromiseLike<QueryResult<PaymentRow[]>>) {
  const query = db.from("crm_quote_bookkeeping_payments").select(PAYMENT_COLUMNS) as unknown as PaymentLookup;
  const result = await apply(query);
  if (result.error) throw new IntakeError(502, "Could not read CRM payments.");
  return result.data || [];
}

async function findPayments(db: SupabaseClient, payload: PaymentPayload) {
  const { externalSource, externalId } = externalIdentity(payload.payment);
  const found = await readPayments(db, (query) => query.eq("external_source", externalSource).eq("external_id", externalId).limit(5));
  const byMessage = await readPayments(db, (query) => query.contains("meta", { email_intake_message_id: payload.messageId }).limit(5));
  const byKey = payload.idempotencyKey === payload.messageId
    ? []
    : await readPayments(db, (query) => query.contains("meta", { idempotency_key: payload.idempotencyKey }).limit(5));
  const aliases: PaymentRow[] = [];
  if (payload.payment.processor === "stripe") {
    aliases.push(...await readPayments(db, (query) => query.eq("external_source", "stripe").contains("meta", { stripe_payment_intent_id: payload.payment.reference }).limit(5)));
  }
  if (payload.payment.processor === "square") {
    aliases.push(...await readPayments(db, (query) => query.contains("meta", { square_payment_id: payload.payment.reference }).limit(5)));
  }
  if (payload.payment.processor === "zelle") {
    aliases.push(
      ...await readPayments(db, (query) => query.eq("external_source", "payment_hub_zelle").eq("external_id", zelleHubExternalId(payload.payment.reference)).limit(5)),
      ...await readPayments(db, (query) => query.eq("external_source", "zelle_email").contains("meta", { source_reference: payload.payment.reference }).limit(5))
    );
  }
  const rows = [...found, ...byMessage, ...byKey, ...aliases];
  const unique = new Map<string, PaymentRow>();
  for (const row of rows) unique.set(row.id, row);
  if ([...unique.values()].length >= 5) throw new IntakeError(409, "Too many CRM payments match this reference.");
  return [...unique.values()];
}

function paymentRecord(payload: PaymentPayload, quoteId: string, jobId: string, entryId: string | null) {
  const { externalSource, externalId } = externalIdentity(payload.payment);
  return {
    quote_id: quoteId,
    job_id: jobId,
    bookkeeping_entry_id: entryId,
    payment_label: paymentLabel(payload.payment.processor, payload.payment.purpose),
    payment_type: paymentType(payload.payment.processor),
    amount: payload.payment.amount,
    paid_at: payload.payment.paidAt,
    source: "crm_quote",
    external_source: externalSource,
    external_id: externalId,
    notes: paymentNotes(payload.payment),
    meta: {
      email_intake_message_id: payload.messageId,
      idempotency_key: payload.idempotencyKey,
      processor: payload.payment.processor,
      reference: payload.payment.reference,
      purpose: payload.payment.purpose,
      recorded_by: EMAIL_INTAKE_ACTOR,
      ...(payload.payment.processor === "stripe"
        ? { stripe_payment_intent_id: payload.payment.reference, stripe_account_id: payload.payment.stripeAccountId }
        : {}),
      ...(payload.payment.processor === "square" ? { square_payment_id: payload.payment.reference } : {}),
      ...(payload.payment.processor === "zelle" ? { zelle_reference: payload.payment.reference } : {}),
      ...(payload.payment.processor === "check"
        ? {
            mercury_transaction_id: payload.payment.reference,
            ...(payload.payment.checkNumber ? { check_number: payload.payment.checkNumber } : {}),
            ...(payload.payment.counterparty ? { counterparty: payload.payment.counterparty } : {})
          }
        : {})
    }
  };
}

function response(payload: PaymentPayload, quoteId: string, jobId: string, jobNumber: string | null, paymentId: string | null, reused: boolean, dryRun: boolean, extra?: Record<string, unknown>) {
  const identity = externalIdentity(payload.payment);
  return {
    type: "PAYMENT" as const,
    dry_run: dryRun,
    reused,
    quote_id: quoteId,
    job_id: jobId,
    job_number: jobNumber,
    payment: {
      id: paymentId,
      processor: payload.payment.processor,
      reference: payload.payment.reference,
      amount: payload.payment.amount,
      paid_at: payload.payment.paidAt,
      external_source: identity.externalSource,
      external_id: identity.externalId
    },
    ...extra
  };
}

async function ensureAudit(db: SupabaseClient, paymentId: string, payload: PaymentPayload, quoteId: string, jobId: string) {
  const existing = (await db
    .from("crm_activity_events")
    .select("id")
    .eq("entity_type", "bookkeeping_payment")
    .eq("entity_id", paymentId)
    .eq("action", "email_intake.payment_recorded")
    .limit(1)) as QueryResult<Array<{ id: string }>>;
  if (existing.error) throw new IntakeError(502, "Could not read the payment audit.");
  if (existing.data?.length) return;
  const saved = await db.from("crm_activity_events").insert({
    actor_email: EMAIL_INTAKE_ACTOR,
    entity_type: "bookkeeping_payment",
    entity_id: paymentId,
    action: "email_intake.payment_recorded",
    after_data: {
      quoteId,
      jobId,
      processor: payload.payment.processor,
      reference: payload.payment.reference,
      amount: payload.payment.amount,
      paidAt: payload.payment.paidAt
    },
    metadata: { message_id: payload.messageId, idempotency_key: payload.idempotencyKey }
  });
  if (saved.error) throw new IntakeError(502, "The payment was saved but its audit event could not be recorded.");
}

export async function recordPayment(db: SupabaseClient, input: unknown, target?: ResolvedIntakeTarget) {
  const payload = parsePayment(input);
  const quote = target
    ? {
        id: target.quoteId,
        job_id: target.jobId,
        quote_number: target.quoteNumber,
        status: target.quoteStatus,
        quote_total: target.quoteTotal,
        materials_cost: target.materialsCost,
        sold_by: null,
        sold_at: target.soldAt,
        approved_at: null,
        ordered_at: null
      }
    : await resolveIntakeQuote(db, payload);
  if (CLOSED.has(String(quote.status || ""))) throw new IntakeError(422, "Payments record against an open quote.");
  const jobId = quote.job_id as string;
  const entryResult = await db.from("crm_quote_bookkeeping_entries").select("id").eq("quote_id", quote.id).limit(2);
  if (entryResult.error) throw new IntakeError(502, "Could not load the job ledger.");
  const entries = (entryResult.data || []) as Array<{ id: string }>;
  if (entries.length > 1) throw new IntakeError(409, "More than one bookkeeping row is linked to this quote.");

  const matches = await findPayments(db, payload);
  const conflicts = matches.filter((row) => !agrees(row, payload, quote.id, jobId));
  if (conflicts.length) throw new IntakeError(409, "This payment reference is already recorded with different details.");
  if (matches.length > 1) throw new IntakeError(409, "More than one CRM payment matches this reference.");
  if (matches.length === 1) {
    if (!payload.dryRun) await ensureAudit(db, matches[0].id, payload, quote.id, jobId);
    return response(payload, quote.id, jobId, quote.quote_number, matches[0].id, true, payload.dryRun);
  }

  const record = paymentRecord(payload, quote.id, jobId, entries[0]?.id || null);
  if (payload.dryRun) {
    return response(payload, quote.id, jobId, quote.quote_number, null, false, true, { would_write: { payment: record } });
  }

  // Ledger insert only. Stripe and Square reconciliation RPCs also move quote
  // status and require processor objects, so this path does not call them.
  const inserted = await db.from("crm_quote_bookkeeping_payments").insert(record).select("id").single() as QueryResult<{ id: string }>;
  if (inserted.error?.code === "23505") {
    const raced = await findPayments(db, payload);
    const racedConflicts = raced.filter((row) => !agrees(row, payload, quote.id, jobId));
    if (raced.length !== 1 || racedConflicts.length) {
      throw new IntakeError(409, "This payment reference was recorded concurrently with different details.");
    }
    await ensureAudit(db, raced[0].id, payload, quote.id, jobId);
    return response(payload, quote.id, jobId, quote.quote_number, raced[0].id, true, false);
  }
  if (inserted.error || !inserted.data) throw new IntakeError(502, "The payment could not be saved.");
  await ensureAudit(db, inserted.data.id, payload, quote.id, jobId);
  return response(payload, quote.id, jobId, quote.quote_number, inserted.data.id, false, false);
}

const VOID_COLUMNS = "id,quote_id,job_id,amount,payment_label,notes,meta";

type VoidRow = {
  id: string;
  quote_id: string | null;
  job_id: string | null;
  amount: number | string | null;
  payment_label: string | null;
  notes: string | null;
  meta: Record<string, unknown> | null;
};

function voidLabel(current: string | null) {
  const label = (current || "").trim();
  if (!label || label === "VOIDED") return "VOIDED";
  if (label.endsWith(" VOIDED")) return label;
  return `${label} VOIDED`;
}

function isVoided(row: VoidRow) {
  const cents = Math.round(Number(row.amount) * 100);
  const label = (row.payment_label || "").trim();
  return cents === 0 && (label === "VOIDED" || label.endsWith(" VOIDED"));
}

function voidNote(existing: string | null, payload: PaymentVoidPayload, when: string) {
  const line = `VOIDED by ${EMAIL_INTAKE_ACTOR} at ${when}. Reason: ${payload.reason}`;
  const prior = (existing || "").trim();
  if (prior.includes(line)) return prior;
  return prior ? `${prior}\n${line}` : line;
}

function voidResponse(payload: PaymentVoidPayload, quoteId: string, jobId: string, jobNumber: string | null, paymentId: string, label: string, reused: boolean, extra?: Record<string, unknown>) {
  return {
    type: "PAYMENT_VOID" as const,
    dry_run: payload.dryRun,
    reused,
    quote_id: quoteId,
    job_id: jobId,
    job_number: jobNumber,
    payment: { id: paymentId, amount: 0, payment_label: label },
    ...extra
  };
}

async function ensureVoidAudit(db: SupabaseClient, paymentId: string, payload: PaymentVoidPayload, quoteId: string, jobId: string, when: string) {
  const existing = (await db
    .from("crm_activity_events")
    .select("id")
    .eq("entity_type", "bookkeeping_payment")
    .eq("entity_id", paymentId)
    .eq("action", "email_intake.payment_voided")
    .limit(1)) as QueryResult<Array<{ id: string }>>;
  if (existing.error) throw new IntakeError(502, "Could not read the payment audit.");
  if (existing.data?.length) return;
  const saved = await db.from("crm_activity_events").insert({
    actor_email: EMAIL_INTAKE_ACTOR,
    entity_type: "bookkeeping_payment",
    entity_id: paymentId,
    action: "email_intake.payment_voided",
    after_data: {
      quoteId,
      jobId,
      paymentId,
      amount: 0,
      who: EMAIL_INTAKE_ACTOR,
      why: payload.reason,
      when
    },
    metadata: { message_id: payload.messageId, idempotency_key: payload.idempotencyKey }
  });
  if (saved.error) throw new IntakeError(502, "The payment was voided but its audit event could not be recorded.");
}

/**
 * Zero a payment that was recorded without bank evidence. The row stays.
 * crm_receipt_payment_progress recalculates deposit and balance from the new amount.
 */
export async function voidPayment(db: SupabaseClient, input: unknown, target?: ResolvedIntakeTarget) {
  const payload = parsePaymentVoid(input);
  const quote = target
    ? {
        id: target.quoteId,
        job_id: target.jobId,
        quote_number: target.quoteNumber,
        status: target.quoteStatus
      }
    : await resolveIntakeQuote(db, payload);
  const jobId = quote.job_id as string;
  const found = await db.from("crm_quote_bookkeeping_payments").select(VOID_COLUMNS).eq("id", payload.paymentId).limit(5);
  if (found.error) throw new IntakeError(502, "Could not read CRM payments.");
  const rows = (found.data || []) as VoidRow[];
  if (rows.length > 1) throw new IntakeError(409, "This payment id is not unique.");
  if (rows.length === 0) throw new IntakeError(422, "No payment matches this payment id.");
  const row = rows[0];
  if (row.quote_id !== quote.id || (row.job_id && row.job_id !== jobId)) {
    throw new IntakeError(409, "This payment belongs to a different job.");
  }
  const label = voidLabel(row.payment_label);
  if (isVoided(row)) {
    if (!payload.dryRun) await ensureVoidAudit(db, row.id, payload, quote.id, jobId, new Date().toISOString());
    return voidResponse(payload, quote.id, jobId, quote.quote_number, row.id, label, true);
  }
  const when = new Date().toISOString();
  const notes = voidNote(row.notes, payload, when);
  const meta = {
    ...(row.meta && typeof row.meta === "object" ? row.meta : {}),
    voided_by: EMAIL_INTAKE_ACTOR,
    voided_at: when,
    void_reason: payload.reason
  };
  const patch = { amount: 0, payment_label: label, notes, meta };
  if (payload.dryRun) {
    return voidResponse(payload, quote.id, jobId, quote.quote_number, row.id, label, false, { would_write: { payment: patch } });
  }
  const updated = await db.from("crm_quote_bookkeeping_payments").update(patch).eq("id", row.id).select("id") as QueryResult<Array<{ id: string }>>;
  if (updated.error) {
    const message = updated.error.message || "";
    if (/reconciled|allocated/i.test(message)) throw new IntakeError(409, "This payment is reconciled and cannot be voided here.");
    throw new IntakeError(502, "The payment could not be voided.");
  }
  const updatedRows = Array.isArray(updated.data) ? updated.data : [];
  if (updatedRows.length !== 1) throw new IntakeError(409, "This payment id is not unique.");
  await ensureVoidAudit(db, row.id, payload, quote.id, jobId, when);
  return voidResponse(payload, quote.id, jobId, quote.quote_number, row.id, label, false);
}
