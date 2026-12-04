import type { SupabaseClient } from "@supabase/supabase-js";
import {
  applyInstallationInvoiceCostOnly,
  isMeasureOnlyInvoice,
  DEFAULT_INSTALLATION_INVOICE_MAILBOX,
  type ExtractedInstallationInvoice,
  type InstallationInvoiceCandidate
} from "@/lib/crm/installation-invoices";
import { EMAIL_INTAKE_ACTOR } from "./constants";
import { IntakeError } from "./errors";
import { resolveIntakeQuote, type IntakeQuote, type ResolvedIntakeTarget } from "./match";
import { parseInstallInvoice, type InstallInvoicePayload } from "./schema";

const SOLD_QUOTE_STATUSES = new Set(["sold", "approved", "ordered", "received", "installed", "invoiced", "paid"]);

const AUDIT_COLUMNS =
  "id,gmail_message_id,extracted_invoice_amount,extracted_invoice_number,matched_quote_id,match_status,raw";

type AuditRow = {
  id: string;
  gmail_message_id: string;
  extracted_invoice_amount: number | string | null;
  extracted_invoice_number: string | null;
  matched_quote_id: string | null;
  match_status: string | null;
  raw: Record<string, unknown> | null;
};

type EntryRow = {
  id: string;
  quote_id: string | null;
  job_id: string | null;
  customer_name: string | null;
  sold_date: string | null;
  total_amount: number | string | null;
  cogs_amount: number | string | null;
  sales_owner: string | null;
  installation_invoice_amount: number | string | null;
  installation_invoice_number: string | null;
  installation_invoice_document_id: string | null;
  installation_invoice_paid_amount: number | string | null;
  installation_match_status: string | null;
  updated_at?: string | null;
  meta?: Record<string, unknown> | null;
};

type QueryResult<T> = { data: T | null; error: { message: string } | null };

function roundMoney(value: unknown) {
  const amount = Number(value || 0);
  if (!Number.isFinite(amount)) return 0;
  return Math.round(amount * 100) / 100;
}

function inboxUrl(id: string) {
  return `https://mail.google.com/mail/u/0/#inbox/${id}`;
}

function sameAmount(left: unknown, right: number) {
  return roundMoney(left) === roundMoney(right);
}

async function loadJob(db: SupabaseClient, jobId: string) {
  const result = await db.from("crm_jobs").select("id,customer_name").eq("id", jobId).maybeSingle();
  if (result.error) throw new IntakeError(502, "Could not load the job.");
  const job = result.data as { id: string; customer_name: string | null } | null;
  if (!job) throw new IntakeError(422, "The quote's job was not found.");
  return job;
}

async function loadEntries(db: SupabaseClient, quoteId: string) {
  const result = (await db
    .from("crm_quote_bookkeeping_entries")
    .select(
      "id,quote_id,job_id,customer_name,sold_date,total_amount,cogs_amount,sales_owner,installation_invoice_amount,installation_invoice_number,installation_invoice_document_id,installation_invoice_paid_amount,installation_match_status,updated_at,meta"
    )
    .eq("quote_id", quoteId)
    .limit(2)) as QueryResult<EntryRow[]>;
  if (result.error) throw new IntakeError(502, "Could not load the installation ledger.");
  const rows = result.data || [];
  if (rows.length > 1) throw new IntakeError(409, "More than one bookkeeping row is linked to this quote.");
  return rows[0] || null;
}

async function loadAudits(db: SupabaseClient, column: "gmail_message_id" | "raw", value: string | Record<string, string>) {
  let query = db.from("crm_installation_invoice_emails").select(AUDIT_COLUMNS);
  query = column === "gmail_message_id"
    ? query.eq("gmail_message_id", value as string)
    : query.contains("raw", value as Record<string, string>);
  const result = (await query.limit(5)) as QueryResult<AuditRow[]>;
  if (result.error) throw new IntakeError(502, "Could not load installation invoice history.");
  const rows = result.data || [];
  if (rows.length > 1) throw new IntakeError(409, "More than one installation invoice matches this message.");
  return rows[0] || null;
}

function auditAgrees(row: AuditRow, payload: InstallInvoicePayload, quoteId: string) {
  const raw = row.raw || {};
  const sameKey = row.gmail_message_id === payload.messageId || raw.idempotency_key === payload.idempotencyKey;
  if (!sameKey) return false;
  const storedDocument = typeof raw.document_id === "string" ? raw.document_id : row.gmail_message_id;
  // A default document id follows the message id. A key replay may use a new
  // message id without naming a different document.
  const documentAgrees = storedDocument === payload.invoice.documentId
    || (storedDocument === row.gmail_message_id && payload.invoice.documentId === payload.messageId);
  return row.extracted_invoice_number === payload.invoice.invoiceNumber
    && (!row.matched_quote_id || row.matched_quote_id === quoteId)
    && documentAgrees
    && sameAmount(row.extracted_invoice_amount, payload.invoice.amount);
}

function ledgerIsIdentical(entry: EntryRow, payload: InstallInvoicePayload, quote: IntakeQuote) {
  const sameIdentity = entry.installation_invoice_document_id === payload.invoice.documentId
    || entry.installation_invoice_number === payload.invoice.invoiceNumber;
  return Boolean(
    sameIdentity
    && sameAmount(entry.installation_invoice_amount, payload.invoice.amount)
    && entry.quote_id === quote.id
    && entry.job_id === quote.job_id
  );
}

function ledgerConflicts(entry: EntryRow, payload: InstallInvoicePayload, quote: IntakeQuote) {
  if (ledgerIsIdentical(entry, payload, quote)) return false;
  return roundMoney(entry.installation_invoice_amount) > 0
    || Boolean(entry.installation_invoice_document_id)
    || roundMoney(entry.installation_invoice_paid_amount) > 0;
}

function candidateFor(quote: IntakeQuote, entry: EntryRow | null, customerName: string): InstallationInvoiceCandidate {
  return {
    source: entry ? "entry" : "quote",
    customerName,
    jobId: quote.job_id,
    quoteId: quote.id,
    entryId: entry?.id || null,
    totalAmount: roundMoney(entry?.total_amount ?? quote.quote_total),
    cogsAmount: roundMoney(entry?.cogs_amount ?? quote.materials_cost),
    salesOwner: entry?.sales_owner ?? quote.sold_by ?? null,
    soldDate: entry?.sold_date || quote.sold_at || quote.approved_at || quote.ordered_at || null,
    existingInstallationAmount: roundMoney(entry?.installation_invoice_amount),
    existingInstallationMatchStatus: entry?.installation_match_status ?? null,
    quoteNumber: quote.quote_number,
    mtsJobNumbers: []
  };
}

function ledgerPreview(payload: InstallInvoicePayload) {
  const thread = payload.invoice.threadId || payload.invoice.documentId;
  return {
    installation_invoice_amount: payload.invoice.amount,
    installation_invoice_document_id: payload.invoice.documentId,
    installation_invoice_number: payload.invoice.invoiceNumber,
    installation_invoice_url: inboxUrl(thread),
    installation_match_status: "matched",
    meta: {
      installationInvoiceSource: "gmail",
      installationInvoiceMessageId: payload.invoice.documentId,
      installationInvoiceAppliedBy: EMAIL_INTAKE_ACTOR
    }
  };
}

function auditInput(payload: InstallInvoicePayload, quote: IntakeQuote, entryId: string | null, customerName: string, status: "matched" | "skipped", reason: string) {
  const now = new Date().toISOString();
  const thread = payload.invoice.threadId || payload.invoice.documentId;
  return {
    mailbox_email: payload.invoice.mailbox || DEFAULT_INSTALLATION_INVOICE_MAILBOX,
    gmail_message_id: payload.messageId,
    gmail_thread_id: payload.invoice.threadId,
    gmail_history_id: null,
    from_email: payload.invoice.fromEmail,
    to_email: payload.invoice.toEmail,
    subject: payload.invoice.subject,
    sent_at: payload.invoice.sentAt,
    snippet: payload.invoice.snippet,
    attachment_names: [],
    email_url: inboxUrl(thread),
    extracted_customer_name: customerName,
    extracted_invoice_amount: payload.invoice.amount,
    extracted_invoice_number: payload.invoice.invoiceNumber,
    extraction_confidence: 1,
    matched_job_id: quote.job_id,
    matched_quote_id: quote.id,
    matched_bookkeeping_entry_id: entryId,
    match_status: status,
    match_confidence: 1,
    match_reason: reason,
    processed_at: now,
    applied_at: status === "matched" ? now : null,
    error_message: null,
    raw: {
      emailKind: "installation_invoice",
      amountConfidence: 1,
      source: "805-financial",
      idempotency_key: payload.idempotencyKey,
      document_id: payload.invoice.documentId
    }
  };
}

async function saveAudit(db: SupabaseClient, input: ReturnType<typeof auditInput>) {
  const saved = await db
    .from("crm_installation_invoice_emails")
    .upsert(input, { onConflict: "gmail_message_id" })
    .select("id")
    .single();
  if (saved.error || !saved.data) throw new IntakeError(502, "Installation invoice audit could not be saved.");
  return String((saved.data as { id: string }).id);
}

function result(payload: InstallInvoicePayload, quote: IntakeQuote, entryId: string | null, reused: boolean, dryRun: boolean, extra?: Record<string, unknown>) {
  return {
    type: "INSTALL_INVOICE" as const,
    dry_run: dryRun,
    reused,
    quote_id: quote.id,
    job_id: quote.job_id,
    job_number: quote.quote_number,
    invoice: {
      message_id: payload.messageId,
      document_id: payload.invoice.documentId,
      invoice_number: payload.invoice.invoiceNumber,
      amount: payload.invoice.amount,
      bookkeeping_entry_id: entryId
    },
    ...extra
  };
}

function quoteFromTarget(target: ResolvedIntakeTarget): IntakeQuote {
  return {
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
  };
}

export async function recordInstallationInvoice(db: SupabaseClient, input: unknown, target?: ResolvedIntakeTarget) {
  const payload = parseInstallInvoice(input);
  if (isMeasureOnlyInvoice(`${payload.invoice.subject || ""}\n${payload.invoice.snippet || ""}`))
    throw new IntakeError(422, "Technical measure invoice belongs in job expenses, not the installation invoice.");
  const quote = target ? quoteFromTarget(target) : await resolveIntakeQuote(db, payload);
  if (!SOLD_QUOTE_STATUSES.has(String(quote.status || ""))) {
    throw new IntakeError(422, "Installation invoices record against a sold quote.");
  }
  const entry = await loadEntries(db, quote.id);
  const job = target ? { customer_name: target.customerName } : await loadJob(db, quote.job_id as string);
  const customerName = entry?.customer_name || job.customer_name || payload.invoice.customerName;
  if (!customerName) throw new IntakeError(422, "The job has no customer name.");

  const byMessage = await loadAudits(db, "gmail_message_id", payload.messageId);
  const byKey = payload.idempotencyKey === payload.messageId
    ? byMessage
    : await loadAudits(db, "raw", { idempotency_key: payload.idempotencyKey });
  if (byMessage && byKey && byMessage.id !== byKey.id) {
    throw new IntakeError(409, "message_id and idempotency_key point at different installation invoices.");
  }
  const audit = byMessage || byKey;
  if (audit && !auditAgrees(audit, payload, quote.id)) {
    throw new IntakeError(409, "This message was already recorded with different invoice details.");
  }
  if (audit && auditAgrees(audit, payload, quote.id)) {
    return result(payload, quote, entry?.id || null, true, payload.dryRun);
  }

  if (entry && ledgerConflicts(entry, payload, quote)) {
    throw new IntakeError(409, "An actual invoice/payment is already recorded; review before replacing it.");
  }

  const identicalLedger = Boolean(entry && ledgerIsIdentical(entry, payload, quote));
  const reason = identicalLedger
    ? `Invoice ${payload.invoice.invoiceNumber} was already processed from another message.`
    : `805 Financial installation invoice matched ${quote.quote_number || quote.id}.`;
  const preview = {
    would_write: {
      ledger: identicalLedger ? null : ledgerPreview(payload),
      audit: auditInput(payload, quote, entry?.id || null, customerName, identicalLedger ? "skipped" : "matched", reason)
    }
  };
  if (payload.dryRun) return result(payload, quote, entry?.id || null, identicalLedger, true, preview);

  if (!identicalLedger) {
    if (!entry && !quote.id) throw new IntakeError(422, "The quote has no ledger target.");
    const extraction: ExtractedInstallationInvoice = {
      customerName,
      invoiceAmount: payload.invoice.amount,
      invoiceNumber: payload.invoice.invoiceNumber,
      contractNumber: quote.quote_number,
      mtsJobNumber: null,
      confidence: 1,
      amountConfidence: 1,
      text: payload.invoice.subject || payload.invoice.invoiceNumber
    };
    await applyInstallationInvoiceCostOnly(
      db,
      candidateFor(quote, entry, customerName),
      extraction,
      { id: payload.invoice.documentId, threadId: payload.invoice.threadId || payload.invoice.documentId },
      EMAIL_INTAKE_ACTOR
    );
  }

  const savedEntry = await loadEntries(db, quote.id);
  const auditId = await saveAudit(
    db,
    auditInput(payload, quote, savedEntry?.id || entry?.id || null, customerName, identicalLedger ? "skipped" : "matched", reason)
  );
  return result(payload, quote, savedEntry?.id || entry?.id || null, identicalLedger, false, { audit_id: auditId });
}
