import { createHmac } from "node:crypto";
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
};

export type ConciergeDraft = {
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
  }): Promise<boolean>;
  load(eventId: string): Promise<ConciergeDraft>;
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

function draftError(error: { message?: string } | null | undefined) {
  const message = error?.message || "";
  if (/authentication is required/i.test(message)) return "Concierge outbox authentication failed.";
  return "Appointment details could not be loaded.";
}

export async function processConciergeAppointmentWebhooks(options: {
  env?: ConciergeEnv;
  store: ConciergeStore;
  fetchImpl?: typeof fetch;
  now?: Date;
  limit?: number;
  warn?: Warn;
  unconfigured?: { logged: boolean };
}) {
  const env = options.env ?? process.env;
  const warn = options.warn ?? ((message: string) => console.warn(message));
  const unconfigured = options.unconfigured ?? unconfiguredLog;
  if (!conciergeWebhookConfigured(env)) {
    noteUnconfigured(warn, unconfigured);
    return { skipped: "unconfigured" as const, claimed: 0, sent: 0, retried: 0, failed: 0, skippedRows: 0 };
  }

  const url = env.CONCIERGE_MANAGER_WEBHOOK_URL!.trim();
  const secret = env.CONCIERGE_MANAGER_WEBHOOK_SECRET!.trim();
  const now = options.now ?? new Date();
  const fetchImpl = options.fetchImpl ?? fetch;
  const rows = await options.store.claim(options.limit ?? 20);
  const summary = { skipped: null, claimed: rows.length, sent: 0, retried: 0, failed: 0, skippedRows: 0 };

  for (const row of rows) {
    const outcome = await deliverOne({ row, url, secret, now, fetchImpl, store: options.store });
    summary[outcome] += 1;
  }
  return summary;
}

async function deliverOne(input: {
  row: ConciergeOutboxRow;
  url: string;
  secret: string;
  now: Date;
  fetchImpl: typeof fetch;
  store: ConciergeStore;
}): Promise<"sent" | "retried" | "failed" | "skippedRows"> {
  const finish = (outcome: "sent" | "retry" | "failed" | "skipped", error: string | null) => input.store.finish({
    id: input.row.id,
    leaseToken: input.row.lease_token || "",
    outcome,
    error,
    nextAttemptAt: outcome === "retry"
      ? new Date(input.now.getTime() + conciergeBackoffMs(input.row.attempts)).toISOString()
      : null,
  });

  let draft: ConciergeDraft;
  try {
    draft = await input.store.load(input.row.event_id);
  } catch (error) {
    console.error("[concierge] appointment details were not loaded", { eventId: input.row.event_id });
    const message = draftError(error instanceof Error ? error : null);
    const failed = input.row.attempts >= CONCIERGE_MAX_ATTEMPTS;
    await finish(failed ? "failed" : "retry", message);
    return failed ? "failed" : "retried";
  }

  if (draft.skipped || !conciergeAppointmentQualifies(draft.event_type, draft.status)) {
    await finish("skipped", null);
    return "skippedRows";
  }

  const payload = buildConciergeAppointmentPayload(draft);
  try {
    const response = await postConciergeWebhook({
      payload,
      env: {
        CONCIERGE_MANAGER_WEBHOOK_URL: input.url,
        CONCIERGE_MANAGER_WEBHOOK_SECRET: input.secret,
      },
      fetchImpl: input.fetchImpl,
      now: input.now,
    });
    if (response.status >= 200 && response.status < 300) {
      await finish("sent", null);
      return "sent";
    }
    console.error("[concierge] appointment webhook delivery failed", { eventId: payload.event_id, status: response.status });
    const failed = input.row.attempts >= CONCIERGE_MAX_ATTEMPTS;
    await finish(failed ? "failed" : "retry", deliveryError(response.status));
    return failed ? "failed" : "retried";
  } catch {
    console.error("[concierge] appointment webhook delivery failed", { eventId: payload.event_id });
    const failed = input.row.attempts >= CONCIERGE_MAX_ATTEMPTS;
    await finish(failed ? "failed" : "retry", "Delivery failed.");
    return failed ? "failed" : "retried";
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
      const { data, error } = await supabase.rpc("crm_concierge_webhook_finish", {
        p_id: input.id,
        p_lease_token: input.leaseToken,
        p_outcome: input.outcome,
        p_error: input.error,
        p_next_attempt_at: input.nextAttemptAt,
      });
      if (error) throw new Error("Concierge outbox finish failed");
      return data === true;
    },
    async load(eventId) {
      return loadConciergeAppointment(supabase, eventId);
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

export async function loadConciergeAppointment(supabase: SupabaseClient, eventId: string): Promise<ConciergeDraft> {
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
  if (!conciergeAppointmentQualifies(event.event_type, event.status)) {
    return { skipped: true, event_id: event.id, event_type: event.event_type, status: event.status };
  }
  const meta = event.meta && typeof event.meta === "object" ? event.meta : {};
  const appointmentCustomer = meta.appointmentCustomer && typeof meta.appointmentCustomer === "object"
    ? meta.appointmentCustomer as Record<string, unknown>
    : {};
  if (!event.job_id) {
    return {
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
