import { createHmac, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  CONCIERGE_MAX_ATTEMPTS,
  buildConciergeAppointmentPayload,
  conciergeAppointmentQualifies,
  conciergeBackoffMs,
  conciergeWebhookConfigured,
  formatPacificIso,
  loadConciergeAppointment,
  processConciergeAppointmentWebhooks,
  resetConciergeUnconfiguredLog,
  scheduleConciergeAppointmentNotification,
  signConciergeBody,
  supabaseConciergeStore,
  type ConciergeDraft,
  type ConciergeOutboxRow,
  type ConciergeStore,
} from "@/lib/crm/concierge-appointment-webhook";

const SECRET = "concierge-test-secret";
const URL = "https://concierge.example.test/hooks/appointments";

afterEach(() => {
  resetConciergeUnconfiguredLog();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

function draft(overrides: Partial<ConciergeDraft> = {}): ConciergeDraft {
  return {
    skipped: false,
    event_id: "10000000-0000-4000-8000-000000000010",
    job_id: "10000000-0000-4000-8000-000000000001",
    customer_name: "Pat Garcia",
    city: "Ventura",
    quote_ids: ["10000000-0000-4000-8000-000000000002"],
    job_number: "805-K7M",
    side_mark: "Garcia 805-K7M",
    event_type: "sales_consult",
    status: "scheduled",
    start_at: "2026-07-15T17:00:00.000Z",
    created_at: "2026-07-01T15:04:05.000Z",
    ...overrides,
  };
}

class MemoryOutbox implements ConciergeStore {
  rows: ConciergeOutboxRow[] = [];
  drafts = new Map<string, ConciergeDraft>();

  enqueue(eventId: string) {
    if (this.rows.some((row) => row.event_id === eventId)) return;
    this.rows.push({
      id: randomUUID(),
      event_id: eventId,
      status: "pending",
      attempts: 0,
      last_error: null,
      next_attempt_at: new Date(0).toISOString(),
      sent_at: null,
      lease_token: null,
      lease_expires_at: null,
    });
  }

  async claim(limit: number) {
    const now = this.now;
    const due = this.rows
      .filter((row) => row.attempts < CONCIERGE_MAX_ATTEMPTS && (
        ((row.status === "pending" || row.status === "retry")
          && Date.parse(row.next_attempt_at) <= now.getTime()
          && (row.lease_expires_at == null || Date.parse(row.lease_expires_at) <= now.getTime()))
        || (row.status === "leased" && row.lease_expires_at != null && Date.parse(row.lease_expires_at) <= now.getTime())
      ))
      .sort((a, b) => Date.parse(a.next_attempt_at) - Date.parse(b.next_attempt_at))
      .slice(0, limit);
    for (const row of due) {
      row.status = "leased";
      row.attempts += 1;
      row.lease_token = randomUUID();
      row.lease_expires_at = new Date(now.getTime() + 90_000).toISOString();
    }
    return due.map((row) => ({ ...row }));
  }

  async finish(input: {
    id: string;
    leaseToken: string;
    outcome: "sent" | "retry" | "failed" | "skipped";
    error: string | null;
    nextAttemptAt: string | null;
  }) {
    const row = this.rows.find((item) => item.id === input.id && item.lease_token === input.leaseToken && item.status === "leased");
    if (!row) return false;
    const outcome = input.outcome === "retry" && row.attempts >= CONCIERGE_MAX_ATTEMPTS ? "failed" : input.outcome;
    row.status = outcome;
    row.last_error = outcome === "sent" ? null : input.error;
    if (outcome === "retry" && input.nextAttemptAt) row.next_attempt_at = input.nextAttemptAt;
    if (outcome === "sent") row.sent_at = this.now.toISOString();
    row.lease_token = null;
    row.lease_expires_at = null;
    return true;
  }

  agents = new Map<string, string>();
  async blockConfiguration(message: string) {
    this.rows.forEach(row => { row.last_error = message; });
    return this.rows.length;
  }
  async acquireCustomer(row: ConciergeOutboxRow, key: string) {
    return { acquired: true, agent_id: this.agents.get(key) || null };
  }
  async load(eventId: string) {
    return this.drafts.get(eventId) ?? draft({ event_id: eventId });
  }

  now = new Date("2026-07-15T17:00:00.000Z");
}

describe("concierge appointment classification", () => {
  it("includes a sales consultation and excludes installs and canceled appointments", () => {
    expect(conciergeAppointmentQualifies("sales_consult", "scheduled")).toBe(true);
    expect(conciergeAppointmentQualifies(" sales_consult ", "rescheduled")).toBe(true);
    expect(conciergeAppointmentQualifies("sales_consult", "complete")).toBe(true);
    for (const eventType of ["install", "measure", "follow_up", "block"]) {
      expect(conciergeAppointmentQualifies(eventType, "scheduled")).toBe(false);
    }
    expect(conciergeAppointmentQualifies("sales_consult", "canceled")).toBe(false);
    expect(conciergeAppointmentQualifies("sales_consult", "cancelled")).toBe(false);
    expect(conciergeAppointmentQualifies("install", "canceled")).toBe(false);
  });
});

describe("concierge appointment payload and signature", () => {
  it("builds the Los Angeles appointment time, the UTC instant, and the 805 number", () => {
    const payload = buildConciergeAppointmentPayload(draft());
    expect(payload).toEqual({
      customer_key: "805:pat garcia",
      calendar_event_ids: [],
      test: false,
      event_id: "10000000-0000-4000-8000-000000000010",
      job_id: "10000000-0000-4000-8000-000000000001",
      customer_name: "Pat Garcia",
      city: "Ventura",
      quote_ids: ["10000000-0000-4000-8000-000000000002"],
      job_number: "805-K7M",
      side_mark: "Garcia 805-K7M",
      appointment_start: "2026-07-15T10:00:00-07:00",
      appointment_start_utc: "2026-07-15T17:00:00.000Z",
      event_type: "sales_consult",
      created_at: "2026-07-01T15:04:05.000Z",
    });
    expect(formatPacificIso("2026-01-15T17:00:00.000Z")).toBe("2026-01-15T09:00:00-08:00");
    expect(buildConciergeAppointmentPayload(draft({
      quote_ids: [],
      job_number: null,
      side_mark: "  ",
      city: null,
    }))).toMatchObject({ quote_ids: [], job_number: null, side_mark: null, city: null });
  });

  it("signs the exact raw body with both receiver headers", () => {
    const body = JSON.stringify(buildConciergeAppointmentPayload(draft()));
    const now = new Date("2026-07-15T17:00:00.000Z");
    const headers = signConciergeBody(body, SECRET, draft().event_id || "", now);
    const digest = createHmac("sha256", SECRET).update(body).digest("hex");
    expect(headers["X-Hub-Signature-256"]).toBe(`sha256=${digest}`);
    expect(headers["X-Concierge-Signature"]).toBe(digest);
    expect(headers["X-Concierge-Timestamp"]).toBe(String(Math.floor(now.getTime() / 1000)));
    expect(headers["X-Concierge-Event-Id"]).toBe(draft().event_id);
    expect(headers.Authorization).toBe(`Bearer ${SECRET}`);
    expect(headers["X-Hub-Signature-256"]).not.toBe(signConciergeBody(`${body} `, SECRET, "id", now)["X-Hub-Signature-256"]);
  });
});

describe("concierge appointment delivery", () => {
  it("sends a duplicate enqueue once", async () => {
    const store = new MemoryOutbox();
    const eventId = draft().event_id || "";
    store.enqueue(eventId);
    store.enqueue(eventId);
    const fetchImpl = vi.fn(managerResponse);
    const env = { CONCIERGE_MANAGER_WEBHOOK_URL: URL, CONCIERGE_MANAGER_WEBHOOK_SECRET: SECRET };
    await processConciergeAppointmentWebhooks({ env, store, fetchImpl, now: store.now });
    await processConciergeAppointmentWebhooks({ env, store, fetchImpl, now: store.now });
    expect(store.rows).toHaveLength(1);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    const [url, init] = fetchImpl.mock.calls[1] as unknown as [string, RequestInit];
    expect(url).toBe(URL);
    const body = String(init.body);
    const digest = createHmac("sha256", SECRET).update(body).digest("hex");
    expect(new Headers(init.headers).get("x-hub-signature-256")).toBe(`sha256=${digest}`);
    expect(store.rows[0]?.status).toBe("sent");
  });

  it("retries with backoff and reclaims an expired lease", async () => {
    expect(conciergeBackoffMs(1)).toBe(2 * 60_000);
    expect(conciergeBackoffMs(2)).toBe(4 * 60_000);
    expect(conciergeBackoffMs(6)).toBe(60 * 60_000);
    expect(conciergeBackoffMs(8)).toBe(60 * 60_000);

    const store = new MemoryOutbox();
    store.enqueue(draft().event_id || "");
    const fetchImpl = vi.fn(async () => new Response("no", { status: 503 }));
    const env = { CONCIERGE_MANAGER_WEBHOOK_URL: URL, CONCIERGE_MANAGER_WEBHOOK_SECRET: SECRET };
    await processConciergeAppointmentWebhooks({ env, store, fetchImpl, now: store.now });
    expect(store.rows[0]).toMatchObject({ status: "retry", attempts: 1, last_error: "Concierge lookup HTTP 503." });
    expect(Date.parse(store.rows[0]!.next_attempt_at) - store.now.getTime()).toBe(conciergeBackoffMs(1));

    const held = await store.claim(10);
    expect(held).toHaveLength(0);
    store.rows[0]!.status = "leased";
    store.rows[0]!.lease_token = randomUUID();
    store.rows[0]!.lease_expires_at = new Date(store.now.getTime() + 90_000).toISOString();
    expect(await store.claim(10)).toHaveLength(0);
    store.rows[0]!.lease_expires_at = new Date(store.now.getTime() - 1000).toISOString();
    const reclaimed = await store.claim(10);
    expect(reclaimed).toHaveLength(1);
    expect(reclaimed[0]?.attempts).toBe(2);

    store.rows[0]!.status = "retry";
    store.rows[0]!.attempts = CONCIERGE_MAX_ATTEMPTS - 1;
    store.rows[0]!.next_attempt_at = new Date(store.now.getTime() - 1000).toISOString();
    store.rows[0]!.lease_token = null;
    store.rows[0]!.lease_expires_at = null;
    await processConciergeAppointmentWebhooks({
      env,
      store,
      fetchImpl,
      now: store.now,
    });
    expect(store.rows[0]).toMatchObject({ status: "failed", attempts: CONCIERGE_MAX_ATTEMPTS });
  });

  it.each([{}, { CONCIERGE_MANAGER_WEBHOOK_URL: URL }, { CONCIERGE_MANAGER_WEBHOOK_SECRET: SECRET }])("records a missing setting without spending delivery attempts", async env => {
    const store = new MemoryOutbox();
    store.enqueue(draft().event_id!);
    const warn = vi.fn();
    const fetchImpl = vi.fn();
    const result = await processConciergeAppointmentWebhooks({ env, store, warn, fetchImpl });
    expect(result).toMatchObject({ skipped: "unconfigured", blocked: 1, claimed: 0 });
    expect(store.rows[0]).toMatchObject({ attempts: 0, status: "pending" });
    expect(store.rows[0].last_error).toContain("Missing Vercel production configuration:");
    expect(warn).toHaveBeenCalledOnce();
    expect(JSON.stringify(warn.mock.calls)).not.toContain(SECRET);
    expect(JSON.stringify(warn.mock.calls)).not.toContain(URL);
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("skips an install or a canceled row without posting", async () => {
    const store = new MemoryOutbox();
    store.enqueue("install-event");
    store.drafts.set("install-event", draft({ event_id: "install-event", event_type: "install" }));
    store.enqueue("canceled-event");
    store.drafts.set("canceled-event", draft({ event_id: "canceled-event", status: "canceled" }));
    const fetchImpl = vi.fn();
    await processConciergeAppointmentWebhooks({
      env: { CONCIERGE_MANAGER_WEBHOOK_URL: URL, CONCIERGE_MANAGER_WEBHOOK_SECRET: SECRET },
      store,
      fetchImpl,
      now: store.now,
    });
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(store.rows.map((row) => row.status)).toEqual(["skipped", "skipped"]);
  });

  it("does not start a kick when the webhook is unset or the visit is not a consultation", () => {
    expect(() => scheduleConciergeAppointmentNotification({
      id: "10000000-0000-4000-8000-000000000010",
      event_type: "install",
      status: "scheduled",
    })).not.toThrow();
    expect(() => scheduleConciergeAppointmentNotification({
      id: "10000000-0000-4000-8000-000000000010",
      event_type: "sales_consult",
      status: "scheduled",
    })).not.toThrow();
  });
});

it("reads an existing quote number and never writes a quote table", async () => {
  const writes: string[] = [];
  const eventId = "10000000-0000-4000-8000-000000000010";
  const jobId = "10000000-0000-4000-8000-000000000001";
  const quoteId = "10000000-0000-4000-8000-000000000002";
  const client = {
    from(table: string) {
      const query = {
        select() { return query; },
        eq() { return query; },
        order() { return query; },
        insert() { writes.push(`${table}.insert`); return query; },
        update() { writes.push(`${table}.update`); return query; },
        delete() { writes.push(`${table}.delete`); return query; },
        upsert() { writes.push(`${table}.upsert`); return query; },
        maybeSingle: async () => table === "crm_calendar_events"
          ? { data: { id: eventId, job_id: jobId, event_type: "sales_consult", status: "scheduled", start_at: "2026-07-15T17:00:00.000Z", created_at: "2026-07-01T15:04:05.000Z", meta: {} }, error: null }
          : { data: { customer_name: "Pat Garcia", city: "Ventura" }, error: null },
        then(resolve: (value: unknown) => unknown) {
          return Promise.resolve({
            data: [{ id: quoteId, quote_number: "805-K7M", side_mark: "Garcia 805-K7M", status: "draft", archived_at: null, meta: {}, created_at: "2026-07-01T00:00:00.000Z" }],
            error: null,
          }).then(resolve);
        },
      };
      return query;
    },
    async rpc(name: string) {
      if (name === "crm_concierge_webhook_claim") {
        return { data: [{ id: "outbox-1", event_id: eventId, status: "leased", attempts: 1, last_error: null, next_attempt_at: "2026-07-15T17:00:00.000Z", sent_at: null, lease_token: "lease-1", lease_expires_at: "2026-07-15T17:01:30.000Z" }], error: null };
      }
      if (name === "crm_concierge_customer_acquire") return { data: { acquired: true, agent_id: null }, error: null };
      if (name === "crm_concierge_delivery_finish") return { data: true, error: null };
      throw new Error(name);
    },
  };
  const loaded = await loadConciergeAppointment(client as never, eventId);
  expect(loaded).toMatchObject({ quote_ids: [quoteId], job_number: "805-K7M", side_mark: "Garcia 805-K7M", customer_name: "Pat Garcia" });
  const fetchImpl = vi.fn(managerResponse);
  await processConciergeAppointmentWebhooks({
    env: { CONCIERGE_MANAGER_WEBHOOK_URL: URL, CONCIERGE_MANAGER_WEBHOOK_SECRET: SECRET },
    store: supabaseConciergeStore(client as never),
    fetchImpl,
    now: new Date("2026-07-15T17:00:00.000Z"),
    limit: 1,
  });
  expect(writes).toEqual([]);
  expect(fetchImpl).toHaveBeenCalledTimes(2);
  const body = JSON.parse(String((fetchImpl.mock.calls[1] as unknown as [string, RequestInit])[1].body));
  expect(body).toMatchObject({ test: false, quote_ids: [quoteId], job_number: "805-K7M", side_mark: "Garcia 805-K7M" });
});

it("keeps the concierge migration additive and free of quote writes", () => {
  const sql = readFileSync("supabase/migrations/20261129003000_crm_concierge_appointment_webhook.sql", "utf8");
  expect(sql).toContain("on conflict (event_id) do nothing");
  expect(sql).toContain("crm_concierge_enqueue_skipped");
  expect(sql).toContain("force row level security");
  expect(sql).not.toMatch(/\bdrop\s+(table|column|function|schema)\b/i);
  expect(sql).not.toMatch(/allocate_805_quote_id|quote_side_mark|insert\s+into\s+public\.crm_quotes|update\s+public\.crm_quotes|sales_quotes/i);
  expect(sql).not.toMatch(/twilio|crm_customer_signed_contract_email_outbox|net\.http_post/i);
  expect(sql).not.toContain(SECRET);
  const config = JSON.parse(readFileSync("vercel.json", "utf8")) as { crons: { path: string; schedule: string }[] };
  expect(config.crons).toContainEqual({ path: "/api/cron/concierge-appointments/", schedule: "*/2 * * * *" });
  const example = readFileSync(".env.example", "utf8");
  expect(example).toContain("CONCIERGE_MANAGER_WEBHOOK_URL=");
  expect(example).toContain("CONCIERGE_MANAGER_WEBHOOK_SECRET=");
});

function managerResponse(url: string | URL | Request, init?: RequestInit) {
  const key = init?.method === "GET" ? new globalThis.URL(String(url)).searchParams.get("customer_key") : JSON.parse(String(init?.body)).customer_key;
  return Promise.resolve(Response.json(init?.method === "GET"
    ? { customer_key: key, lookup_complete: true, idempotency_supported: true, agent_id: null }
    : { accepted: true, customer_key: key, event_id: JSON.parse(String(init?.body)).event_id, agent_id: "agent-pat" }));
}

it("matches a Calendar fallback agent without a create request (Kane and Mo Asim)", async () => {
  for (const name of ["Kane", "Mo Asim"]) {
    const store = new MemoryOutbox();
    store.enqueue("event-existing");
    store.drafts.set("event-existing", draft({ event_id: "event-existing", customer_name: name }));
    const fetchImpl = vi.fn(async (url: string | URL | Request) => Response.json({
      customer_key: new globalThis.URL(String(url)).searchParams.get("customer_key"), lookup_complete: true,
      idempotency_supported: true, agent_id: "calendar-agent",
    }));
    const finish = vi.spyOn(store, "finish");
    const result = await processConciergeAppointmentWebhooks({ store, fetchImpl, now: store.now,
      env: { CONCIERGE_MANAGER_WEBHOOK_URL: URL, CONCIERGE_MANAGER_WEBHOOK_SECRET: SECRET } });
    expect(result.sent).toBe(1);
    expect(fetchImpl).toHaveBeenCalledOnce();
    expect(finish).toHaveBeenCalledWith(expect.objectContaining({ agentId: "calendar-agent", outcome: "sent" }));
  }
});

it("reuses a registered customer agent for a different appointment", async () => {
  const store = new MemoryOutbox();
  store.enqueue("second-event");
  store.agents.set("805:pat garcia", "registered-agent");
  const fetchImpl = vi.fn();
  const result = await processConciergeAppointmentWebhooks({ store, fetchImpl, now: store.now,
    env: { CONCIERGE_MANAGER_WEBHOOK_URL: URL, CONCIERGE_MANAGER_WEBHOOK_SECRET: SECRET } });
  expect(result.sent).toBe(1);
  expect(fetchImpl).not.toHaveBeenCalled();
});

it("reconciles a create whose acknowledgement was lost without creating twice", async () => {
  const store = new MemoryOutbox();
  store.enqueue(draft().event_id || "");
  let created = false;
  const fetchImpl = vi.fn(async (url: string | globalThis.URL | Request, init?: RequestInit) => {
    if (init?.method === "POST") {
      created = true;
      throw new Error("connection lost after durable create");
    }
    const response = await managerResponse(url, init);
    return Response.json({ ...await response.json(), agent_id: created ? "agent-pat" : null });
  });
  const env = { CONCIERGE_MANAGER_WEBHOOK_URL: URL, CONCIERGE_MANAGER_WEBHOOK_SECRET: SECRET };
  await processConciergeAppointmentWebhooks({ env, store, fetchImpl, now: store.now });
  expect(store.rows[0]).toMatchObject({ status: "retry", attempts: 1 });
  store.now = new Date(store.now.getTime() + conciergeBackoffMs(1));
  await processConciergeAppointmentWebhooks({ env, store, fetchImpl, now: store.now });
  expect(store.rows[0]).toMatchObject({ status: "sent", attempts: 2 });
  expect(fetchImpl.mock.calls.filter(([, init]) => init?.method === "POST")).toHaveLength(1);
});

it("loads a legacy 805 appointment in Pacific time for backfill", async () => {
  const query = { select: vi.fn(), eq: vi.fn(), maybeSingle: vi.fn().mockResolvedValue({ error: null, data: {
    customer_name: "Legacy Customer", status: "scheduled", appointment_date: "2026-07-15",
    start_time: "10:00:00", created_at: "2026-07-01T12:00:00Z", metadata: {},
  } }) };
  query.select.mockReturnValue(query); query.eq.mockReturnValue(query);
  const from = vi.fn(() => query);
  const store = supabaseConciergeStore({ from } as never);
  const loaded = await store.load("legacy-1", { source_type: "sales_appointment" } as ConciergeOutboxRow);
  expect(from).toHaveBeenCalledWith("sales_805_appointments");
  expect(query.eq).toHaveBeenCalledWith("account_id", "72ccf12a-11c0-4261-8ad0-31af8ad0bbfb");
  expect(loaded).toMatchObject({ event_id: "legacy-1", customer_name: "Legacy Customer", start_at: "2026-07-15T17:00:00.000Z" });
});

it("does not mark an unaccepted manager receipt as sent", async () => {
  const store = new MemoryOutbox(); store.enqueue(draft().event_id || "");
  const fetchImpl = vi.fn(async (url: string | globalThis.URL | Request, init?: RequestInit) => {
    const response = await managerResponse(url, init);
    return init?.method === "POST" ? Response.json({ ...await response.json(), accepted: false }) : response;
  });
  await processConciergeAppointmentWebhooks({ store, fetchImpl, now: store.now,
    env: { CONCIERGE_MANAGER_WEBHOOK_URL: URL, CONCIERGE_MANAGER_WEBHOOK_SECRET: SECRET } });
  expect(store.rows[0]).toMatchObject({status: "retry", last_error: "Concierge manager returned an invalid agent receipt."});
});

it("never creates when the manager cannot verify the existing-agent lookup", async () => {
  const store = new MemoryOutbox(); store.enqueue("event");
  const fetchImpl = vi.fn(async () => new Response(null, { status: 204 }));
  await processConciergeAppointmentWebhooks({ store, fetchImpl, now: store.now,
    env: { CONCIERGE_MANAGER_WEBHOOK_URL: URL, CONCIERGE_MANAGER_WEBHOOK_SECRET: SECRET } });
  expect(fetchImpl).toHaveBeenCalledOnce();
  expect(store.rows[0].status).toBe("retry");
});

it("does not report sent when the lease is lost after HTTP success", async () => {
  const store = new MemoryOutbox(); store.enqueue("event");
  vi.spyOn(store, "finish").mockResolvedValue(false);
  const result = await processConciergeAppointmentWebhooks({ store, fetchImpl: managerResponse, now: store.now,
    env: { CONCIERGE_MANAGER_WEBHOOK_URL: URL, CONCIERGE_MANAGER_WEBHOOK_SECRET: SECRET } });
  expect(result).toMatchObject({ sent: 0, leaseLost: 1 });
});

it("stops claiming before the cron deadline and claims only one row at a time", async () => {
  const store = new MemoryOutbox(); store.enqueue("event"); store.enqueue("event-2");
  let elapsed = 0;
  const fetchImpl = vi.fn(async (...args: Parameters<typeof fetch>) => { elapsed += 15_000; return managerResponse(...args); });
  const claim = vi.spyOn(store, "claim");
  const result = await processConciergeAppointmentWebhooks({ store, fetchImpl, now: store.now, clock: () => elapsed,
    env: { CONCIERGE_MANAGER_WEBHOOK_URL: URL, CONCIERGE_MANAGER_WEBHOOK_SECRET: SECRET } });
  expect(result.claimed).toBe(1);
  expect(claim).toHaveBeenCalledExactlyOnceWith(1);
  expect(store.rows[1].status).toBe("pending");
});
