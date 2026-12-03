import { createHmac } from "node:crypto";
import { readFileSync } from "node:fs";
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const fetchMock = vi.hoisted(() => vi.fn());
const db = vi.hoisted(() => ({
  insert: vi.fn(),
  update: vi.fn(),
  upsert: vi.fn(),
  getSupabaseServiceClient: vi.fn(),
}));

vi.mock("@/lib/supabase-server", () => ({
  getSupabaseServiceClient: db.getSupabaseServiceClient,
}));

vi.mock("@/lib/finance/mercury-banker-wake", async () => {
  const actual = await vi.importActual<typeof import("@/lib/finance/mercury-banker-wake")>("@/lib/finance/mercury-banker-wake");
  return {
    ...actual,
    postMercuryBankerWake: (payload: Parameters<typeof actual.postMercuryBankerWake>[0], env?: Record<string, string | undefined>) =>
      actual.postMercuryBankerWake(payload, env, fetchMock),
  };
});

import { getSupabaseServiceClient } from "@/lib/supabase-server";
import { POST } from "./route";

const TOKEN = "mercury-banker-test-token";
const SECRET = "banker-wake-secret";
const URL = "https://api2.cursor.sh/automations/webhook/wake-fixture";

function request(authorization?: string) {
  const headers = new Headers();
  if (authorization !== undefined) headers.set("authorization", authorization);
  return new NextRequest("https://www.805shutters.com/api/webhooks/mercury/test-wake/", { method: "POST", headers });
}

describe("POST /api/webhooks/mercury/test-wake/", () => {
  beforeEach(() => {
    fetchMock.mockReset();
    db.insert.mockReset();
    db.update.mockReset();
    db.upsert.mockReset();
    db.getSupabaseServiceClient.mockReset();
    db.getSupabaseServiceClient.mockReturnValue({
      from: () => ({ insert: db.insert, update: db.update, upsert: db.upsert }),
    });
    vi.unstubAllEnvs();
    vi.spyOn(console, "info").mockImplementation(() => undefined);
    vi.spyOn(console, "error").mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it("returns 503 when the test token is unset and does not post", async () => {
    vi.stubEnv("MERCURY_BANKER_WAKE_URL", URL);
    vi.stubEnv("MERCURY_BANKER_WAKE_SECRET", SECRET);
    const response = await POST(request(`Bearer ${TOKEN}`));
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ skipped: "unconfigured" });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(getSupabaseServiceClient).not.toHaveBeenCalled();
    expect(db.insert).not.toHaveBeenCalled();
    expect(db.update).not.toHaveBeenCalled();
    expect(db.upsert).not.toHaveBeenCalled();
  });

  it("returns 401 for a missing or wrong token and does not post", async () => {
    vi.stubEnv("MERCURY_BANKER_TEST_TOKEN", TOKEN);
    vi.stubEnv("MERCURY_BANKER_WAKE_URL", URL);
    vi.stubEnv("MERCURY_BANKER_WAKE_SECRET", SECRET);
    const missing = await POST(request());
    expect(missing.status).toBe(401);
    expect(await missing.json()).toEqual({ message: "Unauthorized" });
    const wrong = await POST(request("Bearer not-the-token"));
    expect(wrong.status).toBe(401);
    const sameLength = await POST(request(`Bearer ${"x".repeat(TOKEN.length)}`));
    expect(sameLength.status).toBe(401);
    const short = await POST(request("Bearer x"));
    expect(short.status).toBe(401);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(db.insert).not.toHaveBeenCalled();
    expect(db.update).not.toHaveBeenCalled();
    expect(db.upsert).not.toHaveBeenCalled();
  });

  it("returns 503 when the wake URL or secret is unset", async () => {
    vi.stubEnv("MERCURY_BANKER_TEST_TOKEN", TOKEN);
    const response = await POST(request(`Bearer ${TOKEN}`));
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ skipped: "unconfigured" });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(console.info).toHaveBeenCalledWith({ bankerWake: "skipped", status: null });
    expect(db.insert).not.toHaveBeenCalled();
    expect(db.update).not.toHaveBeenCalled();
    expect(db.upsert).not.toHaveBeenCalled();
  });

  it("posts the fixed test wake and writes nothing", async () => {
    vi.stubEnv("MERCURY_BANKER_TEST_TOKEN", TOKEN);
    vi.stubEnv("MERCURY_BANKER_WAKE_URL", URL);
    vi.stubEnv("MERCURY_BANKER_WAKE_SECRET", SECRET);
    fetchMock.mockResolvedValue(new Response("accepted", { status: 200 }));
    const before = Math.floor(Date.now() / 1000);
    const response = await POST(request(`Bearer ${TOKEN}`));
    const after = Math.floor(Date.now() / 1000);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ test: true, status: 200 });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [target, init] = fetchMock.mock.calls[0] as [URL, RequestInit];
    expect(String(target)).toBe(URL);
    const headers = new Headers(init.headers);
    expect(headers.get("authorization")).toBe(`Bearer ${SECRET}`);
    const raw = String(init.body);
    const signature = headers.get("x-805-banker-signature") || "";
    const timestamp = signature.match(/^t=(\d+),v1=([a-f0-9]{64})$/);
    expect(timestamp).not.toBeNull();
    expect(timestamp?.[2]).toBe(createHmac("sha256", SECRET).update(`${timestamp?.[1]}.${raw}`).digest("hex"));
    const body = JSON.parse(raw) as Record<string, unknown>;
    expect(body.status).toBe("sent");
    expect(body.amount).toBe(0.01);
    expect(body.counterpartyName).toBe("TEST WAKE DO NOT RECORD");
    expect(body.kind).toBe("test");
    expect(body.accountLast4).toBeNull();
    expect(body.checkNumber).toBeNull();
    const transactionId = String(body.transactionId);
    expect(transactionId).toMatch(/^test-wake-\d+$/);
    const seconds = Number(transactionId.slice("test-wake-".length));
    expect(seconds).toBeGreaterThanOrEqual(before);
    expect(seconds).toBeLessThanOrEqual(after);
    expect(body.context).toBe(
      `MERCURY BANK EVENT | transaction.created | ${transactionId} | sent | $0.01 | TEST WAKE DO NOT RECORD`,
    );
    expect(raw).not.toContain(SECRET);
    expect(raw).not.toContain(TOKEN);
    expect(raw).not.toContain(URL);
    expect(console.info).toHaveBeenCalledWith({ bankerWake: "ok", status: 200 });
    const logged = JSON.stringify(vi.mocked(console.info).mock.calls);
    expect(logged).not.toContain(URL);
    expect(logged).not.toContain(SECRET);
    expect(logged).not.toContain(TOKEN);
    expect(getSupabaseServiceClient).not.toHaveBeenCalled();
    expect(db.insert).not.toHaveBeenCalled();
    expect(db.update).not.toHaveBeenCalled();
    expect(db.upsert).not.toHaveBeenCalled();
    const source = readFileSync("src/app/api/webhooks/mercury/test-wake/route.ts", "utf8");
    expect(source).not.toMatch(/crm_mercury_events|crm_bank_credits|crm_quote_bookkeeping_payments|getSupabaseServiceClient|insertReceivedPayment|sendSms|twilio/i);
  });
});
