import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { NextRequest } from "next/server";
import type { SupabaseClient } from "@supabase/supabase-js";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/crm/stripe-collection", async () => {
  const actual = await vi.importActual<typeof import("@/lib/crm/stripe-collection")>("@/lib/crm/stripe-collection");
  return { ...actual, createStripePaymentLink: vi.fn() };
});

import { createStripePaymentLink, LegacySquareHoldError } from "@/lib/crm/stripe-collection";
import { botPayLinkEnabled, handleBotPayLink, pacificDayStart } from "./bot-pay-link";

const SECRET = "ab".repeat(32);
const HASH = createHash("sha256").update(SECRET, "utf8").digest("hex");
const QUOTE_ID = "11111111-1111-4111-8111-111111111111";
const JOB_ID = "22222222-2222-4222-8222-222222222222";
const REQUEST_ID = "33333333-3333-4333-8333-333333333333";
const PHONE = "8055550199";
const EMAIL = "secret.customer@example.test";
const NOW = new Date("2026-12-10T20:00:00.000Z");
const ENV = { STRIPE_COLLECTION_ENABLED: "true" };

type Filter = ["eq" | "is" | "gte" | "in", string, unknown];
type Row = Record<string, unknown>;

function createDb() {
  const tables: Record<string, Row[]> = {
    crm_bot_pay_keys: [{ bot: "sms", key_sha256: HASH, enabled: true, revoked_at: null }],
    crm_settings: [{ key: "bot_pay_link", value: 1 }],
    crm_bot_pay_requests: [],
    crm_quotes: [{
      id: QUOTE_ID,
      job_id: JOB_ID,
      status: "sold",
      quote_number: "805-0493",
      customer_email: EMAIL,
      customer_phone: PHONE,
      meta: {},
    }],
    crm_jobs: [{
      id: JOB_ID,
      customer_name: "Ada Customer",
      phone: PHONE,
      email: EMAIL,
      address: "10 Secret St",
    }],
  };
  const queries: Array<{ table: string; filters: Filter[] }> = [];
  let balance: unknown = 131027;

  function match(row: Row, filters: Filter[]) {
    return filters.every(([op, column, value]) => {
      if (column.includes("->>")) {
        const [parent, key] = column.split("->>");
        const meta = (row[parent] ?? {}) as Record<string, unknown>;
        const current = meta[key] ?? null;
        return op === "is" && current === value;
      }
      const current = row[column];
      if (op === "eq" || op === "is") return current === value;
      if (op === "gte") return String(current) >= String(value);
      if (op === "in") return Array.isArray(value) && (value as unknown[]).includes(current);
      return false;
    });
  }

  function from(table: string) {
    const filters: Filter[] = [];
    let head = false;
    const rows = () => (tables[table] || []).filter((row) => match(row, filters));
    const builder = {
      select(_columns: string, options?: { head?: boolean }) {
        head = Boolean(options?.head);
        return builder;
      },
      eq(column: string, value: unknown) {
        filters.push(["eq", column, value]);
        return builder;
      },
      is(column: string, value: unknown) {
        filters.push(["is", column, value]);
        return builder;
      },
      gte(column: string, value: unknown) {
        filters.push(["gte", column, value]);
        return builder;
      },
      in(column: string, value: unknown) {
        filters.push(["in", column, value]);
        return builder;
      },
      limit() {
        return builder;
      },
      maybeSingle() {
        queries.push({ table, filters: [...filters] });
        return Promise.resolve({ data: rows()[0] ?? null, error: null });
      },
      insert(row: Row) {
        queries.push({ table, filters: [...filters] });
        if (table === "crm_bot_pay_requests" && tables[table].some((existing) => existing.request_id === row.request_id)) {
          return Promise.resolve({ error: { code: "23505", message: "duplicate" } });
        }
        tables[table].push(row);
        return Promise.resolve({ error: null });
      },
      then(resolve: (value: unknown) => unknown, reject?: (reason: unknown) => unknown) {
        queries.push({ table, filters: [...filters] });
        const found = rows();
        const payload = head
          ? { data: null, count: found.length, error: null }
          : { data: found, error: null };
        return Promise.resolve(payload).then(resolve, reject);
      },
    };
    return builder;
  }

  return {
    tables,
    queries,
    client: {
      from,
      rpc: vi.fn(async (name: string) => ({ data: name === "stripe_target_balance" ? balance : null, error: null })),
    } as unknown as SupabaseClient & { rpc: ReturnType<typeof vi.fn> },
    setBalance(value: unknown) {
      balance = value;
    },
  };
}

function request(body: unknown, authorization: string | null = `Bearer ${SECRET}`) {
  const headers = new Headers({ "content-type": "application/json" });
  if (authorization) headers.set("authorization", authorization);
  return new NextRequest("https://www.805shutters.com/api/bot/pay-link", {
    method: "POST",
    headers,
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}

function payload(overrides: Record<string, unknown> = {}) {
  return {
    job_number: "805-493",
    requested_by: "sms",
    request_id: REQUEST_ID,
    dry_run: true,
    ...overrides,
  };
}

async function call(db: ReturnType<typeof createDb>, body: unknown = payload(), authorization?: string | null, env: Record<string, string | undefined> = ENV) {
  const response = await handleBotPayLink(request(body, authorization), {
    db: db.client,
    env,
    now: () => NOW,
  });
  return { status: response.status, body: await response.json(), headers: response.headers };
}

describe("bot pay link", () => {
  let db: ReturnType<typeof createDb>;

  beforeEach(() => {
    vi.clearAllMocks();
    db = createDb();
    vi.mocked(createStripePaymentLink).mockResolvedValue({
      id: "cs_test_1",
      orderId: "cs_test_1",
      url: "https://checkout.stripe.com/c/pay/fixture",
      provider: "stripe",
      requestId: "req-1",
      reused: false,
      expiresAt: "2026-12-11T18:00:00.000Z",
    });
  });

  it("rejects a bad key with no detail and no lookup", async () => {
    const result = await call(db, payload(), `Bearer ${"cd".repeat(32)}`);
    expect(result.status).toBe(401);
    expect(result.body).toEqual({ ok: false, error: "bad_key" });
    expect(db.queries.map((query) => query.table)).toEqual(["crm_bot_pay_keys"]);
    expect(createStripePaymentLink).not.toHaveBeenCalled();
  });

  it("rejects a revoked key", async () => {
    db.tables.crm_bot_pay_keys[0].revoked_at = "2026-12-01T00:00:00.000Z";
    const result = await call(db);
    expect(result.status).toBe(401);
    expect(result.body).toEqual({ ok: false, error: "bad_key" });
    expect(db.queries.some((query) => query.table === "crm_quotes")).toBe(false);
    expect(createStripePaymentLink).not.toHaveBeenCalled();
  });

  it("rejects a requested_by value that does not match the key's bot", async () => {
    const result = await call(db, payload({ requested_by: "email" }));
    expect(result.status).toBe(400);
    expect(result.body).toEqual({ ok: false, error: "bad_request" });
    expect(db.queries.some((query) => query.table === "crm_quotes")).toBe(false);
    expect(createStripePaymentLink).not.toHaveBeenCalled();
  });

  it("stops at flag_off before lookup", async () => {
    db.tables.crm_settings[0].value = 0;
    const result = await call(db, payload(), undefined, {});
    expect(result.status).toBe(503);
    expect(result.body).toEqual({ ok: false, error: "flag_off" });
    expect(db.queries.some((query) => query.table === "crm_quotes")).toBe(false);
    expect(db.client.rpc).not.toHaveBeenCalled();
    expect(createStripePaymentLink).not.toHaveBeenCalled();
    expect(db.tables.crm_bot_pay_requests).toMatchObject([{ result: "flag_off", dry_run: true }]);
  });

  it("dry run returns the amount and does not call Stripe or write a stripe row", async () => {
    const result = await call(db);
    expect(result.status).toBe(200);
    expect(result.body).toEqual({ ok: true, dry_run: true, would_create: true, amount_cents: 131027 });
    expect(createStripePaymentLink).not.toHaveBeenCalled();
    expect(db.client.rpc).toHaveBeenCalledTimes(1);
    expect(db.client.rpc).toHaveBeenCalledWith("stripe_target_balance", {
      p_quote: QUOTE_ID,
      p_entry: null,
      p_job: JOB_ID,
    });
    expect(db.queries.some((query) => query.table === "crm_stripe_requests")).toBe(false);
    expect(db.tables.crm_bot_pay_requests).toMatchObject([{
      result: "ok",
      dry_run: true,
      amount_cents: 131027,
      quote_id: QUOTE_ID,
      reused: false,
    }]);
  });

  it("maps 805-493 to quote 805-0493 and ignores a deleted twin", async () => {
    db.tables.crm_quotes.push({
      id: "44444444-4444-4444-8444-444444444444",
      job_id: JOB_ID,
      status: "sold",
      quote_number: "805-0493",
      meta: { deleted_at: "2026-01-01T00:00:00.000Z" },
    });
    const result = await call(db);
    expect(result.status).toBe(200);
    expect(db.queries.some((query) => query.table === "crm_quotes" && query.filters.some((filter) => filter[1] === "quote_number" && filter[2] === "805-0493"))).toBe(true);
    expect(result.body.amount_cents).toBe(131027);
  });

  it("refuses a revision suffix", async () => {
    const result = await call(db, payload({ job_number: "805-493-R1" }));
    expect(result.status).toBe(409);
    expect(result.body).toEqual({ ok: false, error: "not_a_contract" });
    expect(db.queries.some((query) => query.table === "crm_quotes")).toBe(false);
    expect(createStripePaymentLink).not.toHaveBeenCalled();
  });

  it("refuses a paid quote", async () => {
    db.tables.crm_quotes[0].status = "paid";
    const result = await call(db);
    expect(result.status).toBe(409);
    expect(result.body).toEqual({ ok: false, error: "already_paid" });
    expect(db.client.rpc).not.toHaveBeenCalled();
    expect(createStripePaymentLink).not.toHaveBeenCalled();
  });

  it("refuses a zero balance", async () => {
    db.setBalance(0);
    const result = await call(db);
    expect(result.status).toBe(409);
    expect(result.body).toEqual({ ok: false, error: "no_balance" });
    expect(createStripePaymentLink).not.toHaveBeenCalled();
  });

  it("returns legacy_square_hold and does not describe a retirement", async () => {
    vi.mocked(createStripePaymentLink).mockRejectedValue(new LegacySquareHoldError());
    const result = await call(db, payload({ dry_run: false }));
    expect(result.status).toBe(409);
    expect(result.body).toEqual({ ok: false, error: "legacy_square_hold" });
    expect(JSON.stringify(result.body)).not.toMatch(/retire/i);
    expect(createStripePaymentLink).toHaveBeenCalledWith(db.client, expect.objectContaining({ legacySquare: "refuse" }));
  });

  it("returns the same checkout url when Stripe reuses an open link", async () => {
    vi.mocked(createStripePaymentLink).mockResolvedValue({
      id: "cs_test_1",
      orderId: "cs_test_1",
      url: "https://checkout.stripe.com/c/pay/same",
      provider: "stripe",
      requestId: "req-1",
      reused: true,
      expiresAt: "2026-12-11T18:00:00.000Z",
    });
    const first = await call(db, payload({ dry_run: false }));
    const second = await call(db, payload({ dry_run: false, request_id: "55555555-5555-4555-8555-555555555555" }));
    expect(first.body.url).toBe("https://checkout.stripe.com/c/pay/same");
    expect(second.body.url).toBe(first.body.url);
    expect(second.body.reused).toBe(true);
  });

  it("rate limits real calls per job, real calls per bot, and dry runs per bot", async () => {
    const seed = (count: number, row: Row) => {
      for (let index = 0; index < count; index += 1) {
        db.tables.crm_bot_pay_requests.push({
          bot: "sms",
          request_id: `66666666-6666-4666-8666-${String(index).padStart(12, "0")}`,
          job_number: "805-493",
          result: "ok",
          dry_run: false,
          ts: "2026-12-10T18:00:00.000Z",
          ...row,
        });
      }
    };

    seed(3, {});
    const perJob = await call(db, payload({ dry_run: false }));
    expect(perJob.status).toBe(429);
    expect(perJob.body).toEqual({ ok: false, error: "rate_limited" });
    expect(createStripePaymentLink).not.toHaveBeenCalled();

    db.tables.crm_bot_pay_requests.length = 0;
    seed(3, { job_number: "805-100" });
    const dryIgnoresJobCap = await call(db, payload({ request_id: "77777777-7777-4777-8777-777777777777" }));
    expect(dryIgnoresJobCap.status).toBe(200);

    db.tables.crm_bot_pay_requests.length = 0;
    seed(20, { job_number: "805-100" });
    const perBot = await call(db, payload({ dry_run: false, request_id: "88888888-8888-4888-8888-888888888888" }));
    expect(perBot.status).toBe(429);

    db.tables.crm_bot_pay_requests.length = 0;
    seed(20, { dry_run: true, job_number: "805-100" });
    const dryCap = await call(db, payload({ request_id: "99999999-9999-4999-8999-999999999999" }));
    expect(dryCap.status).toBe(429);
    expect(dryCap.body.error).toBe("rate_limited");
  });

  it("never returns a phone, email, or address", async () => {
    const result = await call(db, payload({ dry_run: false }));
    expect(result.status).toBe(200);
    const encoded = JSON.stringify(result.body);
    expect(encoded).not.toContain(PHONE);
    expect(encoded).not.toContain(EMAIL);
    expect(encoded).not.toContain("10 Secret St");
    expect(encoded).not.toContain("Ada Customer");
    expect(result.body).toEqual({
      ok: true,
      url: "https://checkout.stripe.com/c/pay/fixture",
      amount_cents: 131027,
      amount: "1310.27",
      expires_at: "2026-12-11T18:00:00.000Z",
      reused: false,
      customer_first: "Ada",
      request_id: REQUEST_ID,
    });
    expect(createStripePaymentLink).toHaveBeenCalledWith(db.client, {
      amountCents: 131027,
      title: "Order balance — 805 Shutters (805-0493)",
      quoteId: QUOTE_ID,
      jobId: JOB_ID,
      paymentType: "balance",
      legacySquare: "refuse",
    });
    expect(JSON.stringify(db.tables.crm_bot_pay_requests)).not.toContain(EMAIL);
    expect(JSON.stringify(db.tables.crm_bot_pay_requests)).not.toContain(PHONE);
  });

  it("rejects a checkout url that is not hosted by checkout.stripe.com", async () => {
    vi.mocked(createStripePaymentLink).mockResolvedValue({
      id: "cs_test_1",
      orderId: "cs_test_1",
      url: "https://checkout.stripe.com.evil/pay",
      provider: "stripe",
      requestId: "req-1",
      reused: false,
      expiresAt: "2026-12-11T18:00:00.000Z",
    });
    const result = await call(db, payload({ dry_run: false }));
    expect(result.status).toBe(503);
    expect(result.body).toEqual({ ok: false, error: "stripe_unavailable" });
    expect(JSON.stringify(result.body)).not.toContain("http");
  });

  it("keeps the flag off for the string off and on only for 1 or on", () => {
    expect(botPayLinkEnabled(0)).toBe(false);
    expect(botPayLinkEnabled("0")).toBe(false);
    expect(botPayLinkEnabled("off")).toBe(false);
    expect(botPayLinkEnabled(undefined)).toBe(false);
    expect(botPayLinkEnabled(1)).toBe(true);
    expect(botPayLinkEnabled("1.00")).toBe(true);
    expect(botPayLinkEnabled("on")).toBe(true);
  });

  it("uses the Pacific calendar day for limits", () => {
    expect(pacificDayStart(new Date("2026-12-11T07:30:00.000Z"))).toBe("2026-12-10T08:00:00.000Z");
    expect(pacificDayStart(new Date("2026-12-11T08:30:00.000Z"))).toBe("2026-12-11T08:00:00.000Z");
    expect(pacificDayStart(new Date("2026-07-15T06:30:00.000Z"))).toBe("2026-07-14T07:00:00.000Z");
  });

  it("does not text, email, or import a delivery client", () => {
    const source = [
      readFileSync(new URL("./bot-pay-link.ts", import.meta.url), "utf8"),
      readFileSync(new URL("../../app/api/bot/pay-link/route.ts", import.meta.url), "utf8"),
    ].join("\n");
    expect(source).not.toMatch(/sendSms|sendEmail|twilio|resend/i);
    expect(source).not.toMatch(/from\("crm_stripe_requests"\)/);
  });
});
