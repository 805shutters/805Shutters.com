import { createHmac } from "node:crypto";
import { ConciergeManagerError, lookupConciergeAgent } from "./concierge-manager";
import { zonedTimeToUtc } from "@/lib/booking/availability";
import type { SupabaseClient } from "@supabase/supabase-js";
import { getSupabaseServiceClient } from "@/lib/supabase-server";

export const CONCIERGE_MAX_ATTEMPTS = 8;
export const CONCIERGE_LEASE_MS = 90_000;
const PACIFIC = "America/Los_Angeles";

export type ConciergeEnv = Record<string, string | undefined>;

export type ConciergeOutboxRow = {
  id: string;
  event_id: string;
  status: string;
  attempts: number;
  last_error: string | null;
  next_attempt_at: string;
  sent_at: string | null;
  lease_token: string | null;
  lease_expires_at: string | null;
  job_id?: string | null;
  source_type?: string;
};

export type ConciergeDraft = {
  customer_key?: string;
  calendar_event_ids?: string[];
  skipped?: boolean;
  event_id?: string;
  job_id?: string | null;
  customer_name?: string | null;
  city?: string | null;
  quote_ids?: string[];
  job_number?: string | null;
  side_mark?: string | null;
  event_type?: string | null;
  status?: string | null;
  start_at?: string | null;
  created_at?: string | null;
};

export type ConciergeAppointmentPayload = {
  customer_key: string;
  calendar_event_ids: string[];
  test: boolean;
  event_id: string;
  job_id: string | null;
  customer_name: string | null;
  city: string | null;
  quote_ids: string[];
  job_number: string | null;
  side_mark: string | null;
  appointment_start: string;
  appointment_start_utc: string;
  event_type: string;
  created_at: string;
};

export type ConciergeStore = {
  claim(limit: number): Promise<ConciergeOutboxRow[]>;
  finish(input: {
    id: string;
    leaseToken: string;
    outcome: "sent" | "retry" | "failed" | "skipped";
    error: string | null;
    nextAttemptAt: string | null;
    agentId?: string | null;
  }): Promise<boolean>;
  load(eventId: string, row?: ConciergeOutboxRow): Promise<ConciergeDraft>;
  blockConfiguration(message: string): Promise<number>;
  acquireCustomer(row: ConciergeOutboxRow, customerKey: string): Promise<{ acquired: boolean; agent_id: string | null }>;
};

type Warn = (message: string) => void;

const unconfiguredLog = { logged: false };

export function resetConciergeUnconfiguredLog() {
  unconfiguredLog.logged = false;
}

/** sales_consult only. install, measure, follow_up, block, and canceled rows are out. */
export function conciergeAppointmentQualifies(eventType: string | null | undefined, status: string | null | undefined) {
  const type = String(eventType || "").trim().toLowerCase();
  const eventStatus = String(status || "").trim().toLowerCase();
  return type === "sales_consult" && eventStatus !== "canceled" && eventStatus !== "cancelled";
}

export function conciergeWebhookConfigured(env: ConciergeEnv = process.env) {
  return Boolean(env.CONCIERGE_MANAGER_WEBHOOK_URL?.trim() && env.CONCIERGE_MANAGER_WEBHOOK_SECRET?.trim());
}

export function conciergeBackoffMs(attempts: number) {
  const minutes = Math.min(60, 2 ** Math.max(attempts, 1));
  return minutes * 60_000;
}

export function formatPacificIso(value: string) {
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return value;
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: PACIFIC,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  }).formatToParts(date);
  const read = (type: string) => parts.find((part) => part.type === type)?.value ?? "";
  const hour = read("hour") === "24" ? "00" : read("hour");
  const wall = Date.UTC(
    Number(read("year")),
    Number(read("month")) - 1,
    Number(read("day")),
    Number(hour),
    Number(read("minute")),
    Number(read("second")),
  );
  const offsetMinutes = Math.round((wall - date.getTime()) / 60_000);
  const sign = offsetMinutes >= 0 ? "+" : "-";
  const absolute = Math.abs(offsetMinutes);
  const offset = `${sign}${String(Math.floor(absolute / 60)).padStart(2, "0")}:${String(absolute % 60).padStart(2, "0")}`;
  return `${read("year")}-${read("month")}-${read("day")}T${hour}:${read("minute")}:${read("second")}${offset}`;
}

export function buildConciergeAppointmentPayload(draft: ConciergeDraft): ConciergeAppointmentPayload {
  const startAt = draft.start_at || "";
  const createdAt = draft.created_at || "";
  const start = new Date(startAt);
  const created = new Date(createdAt);
  return {
    customer_key: draft.customer_key || conciergeCustomerKey(draft.customer_name),
    calendar_event_ids: draft.calendar_event_ids || [],
    test: false,
    event_id: String(draft.event_id || ""),
    job_id: draft.job_id ?? null,
    customer_name: blankToNull(draft.customer_name),
    city: blankToNull(draft.city),
    quote_ids: Array.isArray(draft.quote_ids) ? draft.quote_ids.filter((id) => typeof id === "string" && id) : [],
    job_number: blankToNull(draft.job_number),
    side_mark: blankToNull(draft.side_mark),
    appointment_start: formatPacificIso(startAt),
    appointment_start_utc: Number.isFinite(start.getTime()) ? start.toISOString() : startAt,
    event_type: String(draft.event_type || ""),
    created_at: Number.isFinite(created.getTime()) ? created.toISOString() : createdAt,
  };
}

/** Obvious fake consultation. Does not read or write the CRM. */
export function buildConciergeTestPayload(now = new Date()): ConciergeAppointmentPayload {
  const instant = now.toISOString();
  return {
    customer_key: "805:test consult",
    calendar_event_ids: [],
    test: true,
    event_id: `test-${now.getTime()}`,
    job_id: null,
    customer_name: "TEST CONSULT",
    city: "TEST CITY",
    quote_ids: [],
    job_number: "805-TEST",
    side_mark: "TEST 805-TEST",
    appointment_start: formatPacificIso(instant),
    appointment_start_utc: instant,
    event_type: "sales_consult",
    created_at: instant,
  };
}

export async function postConciergeWebhook(input: {
  payload: ConciergeAppointmentPayload;
  env?: ConciergeEnv;
  fetchImpl?: typeof fetch;
  now?: Date;
  warn?: Warn;
  unconfigured?: { logged: boolean };
}): Promise<{ status: number; skipped?: "unconfigured" }> {
  const env = input.env ?? process.env;
  const warn = input.warn ?? ((message: string) => console.warn(message));
  const unconfigured = input.unconfigured ?? unconfiguredLog;
  if (!conciergeWebhookConfigured(env)) {
    noteUnconfigured(warn, unconfigured);
    return { status: 0, skipped: "unconfigured" };
  }
  const body = JSON.stringify(input.payload);
  const response = await (input.fetchImpl ?? fetch)(env.CONCIERGE_MANAGER_WEBHOOK_URL!.trim(), {
    method: "POST",
    headers: signConciergeBody(body, env.CONCIERGE_MANAGER_WEBHOOK_SECRET!.trim(), input.payload.event_id, input.now ?? new Date()),
    body,
    redirect: "error",
    signal: AbortSignal.timeout(10_000),
  });
  return { status: response.status };
}

export function signConciergeBody(body: string, secret: string, eventId: string, now = new Date()) {
  const digest = createHmac("sha256", secret).update(body).digest("hex");
  return {
    "Content-Type": "application/json",
    "X-Hub-Signature-256": `sha256=${digest}`,
    "X-Concierge-Signature": digest,
    "X-Concierge-Timestamp": String(Math.floor(now.getTime() / 1000)),
    "X-Concierge-Event-Id": eventId,
    Authorization: `Bearer ${secret}`,
    "Idempotency-Key": `805:concierge:event:${eventId}`,
  };
}

function blankToNull(value: string | null | undefined) {
  const text = String(value || "").trim();
  return text || null;
}

function noteUnconfigured(warn: Warn, state: { logged: boolean }) {
  if (state.logged) return;
  state.logged = true;
  warn("[concierge] appointment webhook is not configured; notifications stay queued.");
}

function deliveryError(status: number) {
  return Number.isInteger(status) ? `HTTP ${status}` : "Delivery failed.";
}

/** Same canonical name key used by 805 customer files; never fall back to "unknown". */
export function conciergeCustomerKey(name: string | null | undefined) {
  const key = String(name || "").trim().toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
  return key ? `805:${key}` : "";
}

export async function processConciergeAppointmentWebhooks(options: {
  env?: ConciergeEnv;
  store: ConciergeStore;
  fetchImpl?: typeof fetch;
  now?: Date;
  limit?: number;
  warn?: Warn;
  clock?: () => number;
}) {
  const env = options.env ?? process.env;
  const clock = options.clock ?? (options.now ? () => options.now!.getTime() : Date.now);
  const started = clock();
  const summary = { skipped: null as null | "unconfigured", claimed: 0, sent: 0, retried: 0, failed: 0, skippedRows: 0, leaseLost: 0, blocked: 0 };
  const missing = ["CONCIERGE_MANAGER_WEBHOOK_URL", "CONCIERGE_MANAGER_WEBHOOK_SECRET"].filter(key => !env[key]?.trim());
  if (missing.length) {
    const message = `Missing Vercel production configuration: ${missing.join(", ")}`;
    (options.warn ?? console.error)(`[concierge] ${message}`);
    summary.blocked = await options.store.blockConfiguration(message);
    summary.skipped = "unconfigured";
    return summary;
  }
  // Claim just in time: never reserve twenty 10-second deliveries in a 60-second function.
  const limit = Math.max(1, Math.min(20, options.limit ?? 20));
  for (let index = 0; index < limit && clock() - started < 25_000; index++) {
    const [row] = await options.store.claim(1);
    if (!row) break;
    summary.claimed++;
    const outcome = await deliverOne({ row, env, store: options.store,
      fetchImpl: options.fetchImpl ?? fetch, now: options.now ?? new Date(), clock });
    summary[outcome]++;
  }
  return summary;
}

async function deliverOne(input: {
  row: ConciergeOutboxRow; env: ConciergeEnv; now: Date; clock: () => number;
  fetchImpl: typeof fetch; store: ConciergeStore;
}): Promise<"sent" | "retried" | "failed" | "skippedRows" | "leaseLost"> {
  const finish = async (outcome: "sent" | "retry" | "failed" | "skipped", error: string | null, agentId?: string | null) => {
    const saved = await input.store.finish({
      id: input.row.id, leaseToken: input.row.lease_token || "", outcome, error, agentId,
      nextAttemptAt: outcome === "retry" ? new Date(Math.max(input.now.getTime(), input.clock()) + conciergeBackoffMs(input.row.attempts)).toISOString() : null,
    });
    if (!saved) return "leaseLost" as const;
    return outcome === "retry" ? "retried" as const : outcome === "skipped" ? "skippedRows" as const : outcome;
  };
  const retry = (message: string) => finish(input.row.attempts >= CONCIERGE_MAX_ATTEMPTS ? "failed" : "retry", message);
  const draft = await input.store.load(input.row.event_id, input.row).catch(() => null);
  if (!draft) return retry("Appointment details could not be loaded.");
  if (draft.skipped || (!input.row.source_type && !conciergeAppointmentQualifies(draft.event_type, draft.status))) return finish("skipped", null);
  const payload = buildConciergeAppointmentPayload(draft);
  if (!payload.customer_key) return retry("Customer identity is missing; reconciliation is required.");
  const reservation = await input.store.acquireCustomer(input.row, payload.customer_key);
  if (!reservation.acquired) return retry("Customer delivery is leased by another worker.");
  if (reservation.agent_id) return finish("sent", null, reservation.agent_id);
  try {
    // A lookup must explicitly attest that the manager reconciles Calendar fallback agents
    // and provides atomic customer idempotency. Unsupported receivers fail closed.
    const headers = signConciergeBody("", input.env.CONCIERGE_MANAGER_WEBHOOK_SECRET!.trim(), payload.event_id, input.now);
    const agentId = await lookupConciergeAgent(payload, input.env.CONCIERGE_MANAGER_WEBHOOK_URL!.trim(), headers, input.fetchImpl);
    if (agentId) return finish("sent", null, agentId);
    // Recheck both leases immediately before any create request.
    const current = await input.store.acquireCustomer(input.row, payload.customer_key);
    if (!current.acquired) return "leaseLost";
    if (current.agent_id) return finish("sent", null, current.agent_id);
    const body = JSON.stringify(payload);
    const response = await input.fetchImpl(input.env.CONCIERGE_MANAGER_WEBHOOK_URL!.trim(), {
      method: "POST", redirect: "error", signal: AbortSignal.timeout(10_000), body,
      headers: { ...signConciergeBody(body, input.env.CONCIERGE_MANAGER_WEBHOOK_SECRET!.trim(), payload.event_id, input.now),
        "Idempotency-Key": payload.customer_key, "X-Concierge-Operation": "ensure-agent" },
    });
    if (!response.ok) return retry(deliveryError(response.status));
    const receipt = await response.json();
    if (receipt?.accepted !== true || receipt.customer_key !== payload.customer_key || receipt.event_id !== payload.event_id ||
        typeof receipt.agent_id !== "string" || !receipt.agent_id.trim()) {
      return retry("Concierge manager returned an invalid agent receipt.");
    }
    return finish("sent", null, receipt.agent_id.trim());
  } catch (error) {
    console.error("[concierge] delivery or reconciliation failed", { eventId: input.row.event_id });
    return retry(error instanceof ConciergeManagerError ? error.message : "Concierge delivery or reconciliation failed.");
  }
}

export function scheduleConciergeAppointmentNotification(event: {
  id?: string | null;
  event_type?: string | null;
  status?: string | null;
}) {
  try {
    if (!event.id || !conciergeAppointmentQualifies(event.event_type, event.status)) return;
    if (!conciergeWebhookConfigured()) return;
    const supabase = getSupabaseServiceClient();
    if (!supabase) return;
    void processConciergeAppointmentWebhooks({ store: supabaseConciergeStore(supabase) }).catch(() => {
      console.error("[concierge] appointment webhook kick failed");
    });
  } catch {
    console.error("[concierge] appointment webhook kick failed");
  }
}

export function supabaseConciergeStore(supabase: SupabaseClient): ConciergeStore {
  return {
    async claim(limit) {
      const { data, error } = await supabase.rpc("crm_concierge_webhook_claim", { p_limit: limit });
      if (error) throw new Error("Concierge outbox claim failed");
      return (Array.isArray(data) ? data : []) as ConciergeOutboxRow[];
    },
    async finish(input) {
      const { data, error } = await supabase.rpc("crm_concierge_delivery_finish", {
        p_id: input.id,
        p_lease_token: input.leaseToken,
        p_outcome: input.outcome,
        p_error: input.error,
        p_next_attempt_at: input.nextAttemptAt,
        p_agent_id: input.agentId ?? null,
      });
      if (error) throw new Error("Concierge outbox finish failed");
      return data === true;
    },
    async blockConfiguration(message) {
      const { data, error } = await supabase.rpc("crm_concierge_configuration_block", { p_error: message });
      if (error) throw new Error("Concierge configuration error could not be recorded");
      return Number(data || 0);
    },
    async acquireCustomer(row, customerKey) {
      const { data, error } = await supabase.rpc("crm_concierge_customer_acquire", {
        p_id: row.id, p_lease_token: row.lease_token, p_customer_key: customerKey,
      });
      if (error) throw new Error("Concierge customer reservation failed");
      return data as { acquired: boolean; agent_id: string | null };
    },
    async load(eventId, row) {
      if (row?.source_type === "job" && row.job_id) return loadConciergeJob(supabase, row.job_id, eventId);
      if (row?.source_type === "sales_appointment") return loadSalesAppointment(supabase, eventId);
      return loadConciergeAppointment(supabase, eventId, row?.source_type === "backfill_appointment");
    },
  };
}

type QuoteRead = {
  id?: string;
  quote_number?: string | null;
  side_mark?: string | null;
  status?: string | null;
  archived_at?: string | null;
  meta?: unknown;
  created_at?: string | null;
};

function liveQuote(quote: QuoteRead) {
  const meta = quote.meta && typeof quote.meta === "object" && !Array.isArray(quote.meta)
    ? quote.meta as Record<string, unknown>
    : {};
  return !quote.archived_at
    && !["archived", "lost"].includes(String(quote.status || ""))
    && !meta.deleted_at
    && !meta.bookkeeping_deleted_at;
}

export async function loadConciergeAppointment(supabase: SupabaseClient, eventId: string, backfill = false): Promise<ConciergeDraft> {
  const eventResult = await supabase
    .from("crm_calendar_events")
    .select("id, job_id, event_type, status, start_at, created_at, meta")
    .eq("id", eventId)
    .maybeSingle();
  if (eventResult.error) throw eventResult.error;
  const event = eventResult.data as {
    id: string;
    job_id: string | null;
    event_type: string;
    status: string;
    start_at: string;
    created_at: string;
    meta?: Record<string, unknown> | null;
  } | null;
  if (!event) return { skipped: true, event_id: eventId };
  if (!(backfill ? ["sales_consult", "measure", "install", "follow_up"].includes(event.event_type) && !["canceled", "cancelled"].includes(event.status) : conciergeAppointmentQualifies(event.event_type, event.status))) {
    return { skipped: true, event_id: event.id, event_type: event.event_type, status: event.status };
  }
  const meta = event.meta && typeof event.meta === "object" ? event.meta : {};
  const appointmentCustomer = meta.appointmentCustomer && typeof meta.appointmentCustomer === "object"
    ? meta.appointmentCustomer as Record<string, unknown>
    : {};
  if (!event.job_id) {
    return {
      calendar_event_ids: Object.values((meta.googleCalendarEventIds || {}) as Record<string, string>).filter(id => typeof id === "string"),
      skipped: false,
      event_id: event.id,
      job_id: null,
      customer_name: textOrNull(appointmentCustomer.name) || textOrNull(meta.customer_name),
      city: textOrNull(appointmentCustomer.city) || textOrNull(meta.city),
      quote_ids: [],
      job_number: null,
      side_mark: null,
      event_type: event.event_type,
      status: event.status,
      start_at: event.start_at,
      created_at: event.created_at,
    };
  }

  const [jobResult, quoteResult] = await Promise.all([
    supabase.from("crm_jobs").select("customer_name, city").eq("id", event.job_id).maybeSingle(),
    supabase.from("crm_quotes").select("id, quote_number, side_mark, status, archived_at, meta, created_at").eq("job_id", event.job_id),
  ]);
  if (jobResult.error) throw jobResult.error;
  if (quoteResult.error) throw quoteResult.error;
  const job = jobResult.data as { customer_name?: string | null; city?: string | null } | null;
  const quotes = ((quoteResult.data || []) as QuoteRead[])
    .filter(liveQuote)
    .sort((left, right) => String(left.created_at || "").localeCompare(String(right.created_at || "")));
  const numbered = [...quotes].reverse().find((quote) => textOrNull(quote.quote_number));
  return {
    calendar_event_ids: Object.values((meta.googleCalendarEventIds || {}) as Record<string, string>).filter(id => typeof id === "string"),
    skipped: false,
    event_id: event.id,
    job_id: event.job_id,
    customer_name: textOrNull(job?.customer_name) || textOrNull(appointmentCustomer.name) || textOrNull(meta.customer_name),
    city: textOrNull(job?.city) || textOrNull(appointmentCustomer.city) || textOrNull(meta.city),
    quote_ids: quotes.flatMap((quote) => quote.id ? [quote.id] : []),
    job_number: textOrNull(numbered?.quote_number),
    side_mark: textOrNull(numbered?.side_mark),
    event_type: event.event_type,
    status: event.status,
    start_at: event.start_at,
    created_at: event.created_at,
  };
}

function textOrNull(value: unknown) {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

async function loadConciergeJob(supabase: SupabaseClient, jobId: string, eventId: string): Promise<ConciergeDraft> {
  const { data: job, error } = await supabase.from("crm_jobs")
    .select("id,customer_name,city,status,appointment_start,created_at").eq("id", jobId).maybeSingle();
  if (error) throw new Error("Job could not be loaded");
  if (!job || ["lost", "archived"].includes(job.status)) return { skipped: true };
  return { event_id: eventId, job_id: jobId, customer_name: job.customer_name, city: job.city,
    event_type: "customer_backfill", status: job.status, start_at: job.appointment_start,
    created_at: job.created_at, quote_ids: [] };
}

async function loadSalesAppointment(supabase: SupabaseClient, eventId: string): Promise<ConciergeDraft> {
  const { data: appointment, error } = await supabase.from("sales_805_appointments")
    .select("id,customer_name,status,appointment_date,start_time,created_at,metadata")
    .eq("account_id", "72ccf12a-11c0-4261-8ad0-31af8ad0bbfb").eq("id", eventId).maybeSingle();
  if (error) throw new Error("805 appointment could not be loaded");
  if (!appointment || ["canceled", "cancelled"].includes(appointment.status)) return { skipped: true };
  return { event_id: eventId, job_id: null, customer_name: appointment.customer_name,
    event_type: "sales_consult", status: appointment.status,
    start_at: zonedTimeToUtc(appointment.appointment_date, appointment.start_time).toISOString(),
    created_at: appointment.created_at, quote_ids: [],
    calendar_event_ids: Object.values(appointment.metadata?.googleCalendarEventIds || {}).filter((id): id is string => typeof id === "string") };
}
