import type { SupabaseClient } from "@supabase/supabase-js";
import { loadCompleteCrmTable } from "./pagination";
import {
  buildStaffTextPlan,
  emptyStaffTextContext,
  resolveStaffTextRecipients,
  staffTextAlertsEnabled,
  staffTextCap,
  staffTextGoLiveAt,
  type IntakeEvent,
  type LedgerPayment,
  type NormalizedJob,
  type NormalizedQuote,
  type OrderRecord,
  type SentStaffAlert,
  type ShipNotice,
  type StaffTextContext,
} from "./staff-text-policy";

type Row = Record<string, unknown>;

function text(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed || null;
}

function numberOrNull(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim() && Number.isFinite(Number(value))) return Number(value);
  return null;
}

async function readRows(client: SupabaseClient, table: string, columns: string, orderColumn: string): Promise<{ ok: true; rows: Row[] } | { ok: false }> {
  try {
    const result = await loadCompleteCrmTable(client, table, orderColumn, columns, "id");
    if (result.error || !result.data) return { ok: false };
    return { ok: true, rows: result.data };
  } catch {
    return { ok: false };
  }
}

function quoteFrom(row: Row): NormalizedQuote | null {
  const quoteId = text(row.id);
  if (!quoteId) return null;
  return {
    quoteId,
    jobId: text(row.job_id),
    sentAt: text(row.sent_at),
    sentVia: text(row.sent_via),
    status: text(row.status),
    phone: text(row.customer_phone),
    email: text(row.customer_email),
    customerName: text(row.customer_name),
    address: text(row.customer_address),
    soldAt: text(row.sold_at),
    signedAt: text(row.signed_at),
    orderedAt: text(row.ordered_at),
    receivedAt: text(row.received_at),
    manufacturerOrderRef: text(row.manufacturer_order_ref),
    manufacturerOrderUrl: text(row.manufacturer_order_url),
    depositRequired: numberOrNull(row.deposit_required),
  };
}

function orderRefFromPayload(payload: unknown): string | null {
  if (!payload || typeof payload !== "object") return null;
  const record = payload as Row;
  return text(record.manufacturer_order_ref) || text(record.manufacturerOrderRef) || text(record.order_ref) || text(record.orderRef);
}

/**
 * Read-only context for the staff text planner.
 * A failed read leaves that source unloaded so the planner will not text.
 */
export async function loadStaffTextContext(client: SupabaseClient | null): Promise<StaffTextContext> {
  if (!client) return emptyStaffTextContext();
  const [jobs, quotes, attempts, deliveries, alerts, payments, books, intake, vendors, notices] = await Promise.all([
    readRows(client, "crm_jobs", "id,phone,email,customer_name,address,deposit_paid", "id"),
    readRows(client, "crm_quotes", "id,job_id,status,sent_at,sent_via,customer_phone,customer_email,customer_name,customer_address,sold_at,signed_at,ordered_at,received_at,manufacturer_order_ref,manufacturer_order_url,deposit_required", "id"),
    readRows(client, "sales_quote_v2_delivery_attempts", "id,delivery_id,channel,state", "id"),
    readRows(client, "sales_quote_v2_deliveries", "id,crm_quote_id", "id"),
    readRows(client, "crm_staff_alerts", "id,job_id,event_type,status,customer_key", "id"),
    readRows(client, "crm_quote_bookkeeping_payments", "id,job_id,quote_id,amount", "id"),
    readRows(client, "crm_quote_bookkeeping_entries", "id,job_id,quote_id,manufacturer_order_ref,manufacturer_order_url", "id"),
    readRows(client, "crm_email_intake_events", "id,job_id,quote_id,event_type,applied,order_ref", "id"),
    readRows(client, "crm_vendor_order_drafts", "id,crm_job_id,crm_quote_id,payload", "id"),
    readRows(client, "crm_shipping_notices", "id,order_ref,tracking,ship_date", "id"),
  ]);

  let alertRows = alerts;
  if (!alerts.ok) {
    alertRows = await readRows(client, "crm_staff_alerts", "id,job_id,event_type,status", "id");
  }

  const attemptsByDelivery = new Map<string, { channel: string | null; state: string | null }[]>();
  if (attempts.ok) {
    for (const row of attempts.rows) {
      const deliveryId = text(row.delivery_id);
      if (!deliveryId) continue;
      const list = attemptsByDelivery.get(deliveryId) || [];
      list.push({ channel: text(row.channel), state: text(row.state) });
      attemptsByDelivery.set(deliveryId, list);
    }
  }
  const attemptsByQuote = new Map<string, { channel: string | null; state: string | null }[]>();
  if (deliveries.ok) {
    for (const row of deliveries.rows) {
      const quoteId = text(row.crm_quote_id);
      const deliveryId = text(row.id);
      if (!quoteId || !deliveryId) continue;
      const list = attemptsByQuote.get(quoteId) || [];
      list.push(...(attemptsByDelivery.get(deliveryId) || []));
      attemptsByQuote.set(quoteId, list);
    }
  }

  const context = emptyStaffTextContext();
  context.historyLoaded = jobs.ok && quotes.ok && attempts.ok && deliveries.ok;
  if (jobs.ok) {
    context.jobs = jobs.rows.map((row): NormalizedJob | null => {
      const jobId = text(row.id);
      if (!jobId) return null;
      return {
        jobId,
        phone: text(row.phone),
        email: text(row.email),
        customerName: text(row.customer_name),
        address: text(row.address),
        depositPaid: numberOrNull(row.deposit_paid),
      };
    }).filter((row): row is NormalizedJob => Boolean(row));
  }
  if (quotes.ok) {
    context.quotes = quotes.rows.map((row) => {
      const quote = quoteFrom(row);
      if (!quote) return null;
      quote.attempts = attemptsByQuote.get(quote.quoteId) || [];
      return quote;
    }).filter((row): row is NormalizedQuote => Boolean(row));
  }
  if (alertRows.ok) {
    context.sentAlerts = alertRows.rows.map((row): SentStaffAlert | null => {
      const eventType = text(row.event_type);
      const status = text(row.status);
      if (!eventType || !status) return null;
      return { jobId: text(row.job_id), eventType, status, customerKey: text(row.customer_key) };
    }).filter((row): row is SentStaffAlert => Boolean(row));
  }
  context.paymentsLoaded = payments.ok;
  if (payments.ok) {
    context.payments = payments.rows.map((row): LedgerPayment => ({
      jobId: text(row.job_id),
      quoteId: text(row.quote_id),
      amount: numberOrNull(row.amount) || 0,
    }));
  }
  context.bookkeepingLoaded = books.ok;
  if (books.ok) {
    context.bookkeeping = books.rows.map((row): OrderRecord => ({
      jobId: text(row.job_id),
      quoteId: text(row.quote_id),
      orderRef: text(row.manufacturer_order_ref),
      orderUrl: text(row.manufacturer_order_url),
    }));
  }
  context.intakeLoaded = intake.ok;
  if (intake.ok) {
    context.intake = intake.rows.map((row): IntakeEvent => ({
      jobId: text(row.job_id),
      quoteId: text(row.quote_id),
      eventType: text(row.event_type) || "",
      applied: row.applied === true,
      orderRef: text(row.order_ref),
    }));
  }
  context.vendorLoaded = vendors.ok;
  if (vendors.ok) {
    context.vendorOrderRefs = vendors.rows.map((row): OrderRecord => ({
      jobId: text(row.crm_job_id),
      quoteId: text(row.crm_quote_id),
      orderRef: orderRefFromPayload(row.payload),
      orderUrl: null,
    }));
  }
  context.noticesLoaded = notices.ok;
  if (notices.ok) {
    context.notices = notices.rows.map((row): ShipNotice | null => {
      const orderRef = text(row.order_ref);
      if (!orderRef) return null;
      return { orderRef, tracking: text(row.tracking), shipDate: text(row.ship_date) };
    }).filter((row): row is ShipNotice => Boolean(row));
  }
  return context;
}

export async function confirmEscalationSend(
  input: {
    job_id?: string;
    quote_id?: string | null;
    event_type: string;
    open_hours?: number;
    customer: string;
    job_number: string;
  },
  now: Date,
  env: Record<string, string | undefined>,
  client: SupabaseClient | null,
): Promise<"text" | "clear" | "unverified" | "deduped" | "stale" | "paused" | "disabled"> {
  if (!staffTextAlertsEnabled(env)) return "paused";
  const recipients = resolveStaffTextRecipients(env);
  if (recipients.disabled) return "disabled";
  if (!input.job_id || input.open_hours == null) return "unverified";
  const loaded = await loadStaffTextContext(client);
  const plan = buildStaffTextPlan({
    enabled: true,
    recipients: recipients.phones,
    cap: staffTextCap(env),
    goLiveAt: staffTextGoLiveAt(env),
    candidates: [{
      jobId: input.job_id,
      quoteId: input.quote_id ?? null,
      customer: input.customer,
      jobNumber: input.job_number,
      eventType: input.event_type,
      openHours: input.open_hours,
      openedAt: new Date(now.getTime() - input.open_hours * 3600000).toISOString(),
    }],
    context: loaded,
  });
  if (plan.send.length > 0) return "text";
  if (plan.unverified.length > 0) return "unverified";
  if (plan.digest) return "stale";
  if (plan.deduped > 0) return "deduped";
  return "clear";
}
