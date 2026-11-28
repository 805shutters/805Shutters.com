import { createHmac } from "node:crypto";
import { readFileSync } from "node:fs";
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { buildConciergeAppointmentPayload } from "@/lib/crm/concierge-appointment-webhook";

const fetchMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/crm/concierge-appointment-webhook", async () => {
  const actual = await vi.importActual<typeof import("@/lib/crm/concierge-appointment-webhook")>(
    "@/lib/crm/concierge-appointment-webhook",
  );
  return {
    ...actual,
    postConciergeWebhook: (input: Parameters<typeof actual.postConciergeWebhook>[0]) =>
      actual.postConciergeWebhook({ ...input, fetchImpl: fetchMock }),
  };
});

import { POST } from "./route";

const SECRET = "concierge-test-secret";
const URL = "https://concierge.example.test/hooks/appointments";

describe("concierge webhook test fire", () => {
  beforeEach(() => {
    fetchMock.mockReset();
    vi.unstubAllEnvs();
    vi.stubEnv("CRON_SECRET", "cron-secret");
    vi.stubEnv("CONCIERGE_MANAGER_WEBHOOK_URL", URL);
    vi.stubEnv("CONCIERGE_MANAGER_WEBHOOK_SECRET", SECRET);
  });

  it("rejects a missing cron secret and does not post", async () => {
    const response = await POST(new NextRequest("https://www.805shutters.com/api/crm/concierge-webhook/test/", { method: "POST" }));
    expect(response.status).toBe(401);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("posts one signed fake payload and returns the receiver status", async () => {
    fetchMock.mockResolvedValue(new Response("accepted", { status: 202 }));
    const response = await POST(new NextRequest("https://www.805shutters.com/api/crm/concierge-webhook/test/", {
      method: "POST",
      headers: { authorization: "Bearer cron-secret" },
    }));
    expect(response.status).toBe(202);
    expect(await response.json()).toEqual({ test: true, status: 202 });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe(URL);
    const body = JSON.parse(String(init.body)) as Record<string, unknown>;
    expect(body).toMatchObject({
      test: true,
      customer_name: "TEST CONSULT",
      city: "TEST CITY",
      quote_ids: [],
      job_number: "805-TEST",
      side_mark: "TEST 805-TEST",
      job_id: null,
      event_type: "sales_consult",
    });
    expect(body.event_id).toMatch(/^test-\d+$/);
    const digest = createHmac("sha256", SECRET).update(String(init.body)).digest("hex");
    const headers = new Headers(init.headers);
    expect(headers.get("x-hub-signature-256")).toBe(`sha256=${digest}`);
    expect(headers.get("x-concierge-signature")).toBe(digest);
    expect(headers.get("x-concierge-event-id")).toBe(body.event_id);
    expect(headers.get("authorization")).toBe(`Bearer ${SECRET}`);
  });

  it("does not touch the CRM when the webhook is unset", async () => {
    vi.stubEnv("CONCIERGE_MANAGER_WEBHOOK_URL", "");
    const response = await POST(new NextRequest("https://www.805shutters.com/api/crm/concierge-webhook/test/", {
      method: "POST",
      headers: { authorization: "Bearer cron-secret" },
    }));
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ test: true, skipped: "unconfigured" });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("marks live appointment payloads as not a test and never writes from this route", () => {
    expect(buildConciergeAppointmentPayload({
      event_id: "10000000-0000-4000-8000-000000000010",
      event_type: "sales_consult",
      status: "scheduled",
      start_at: "2026-07-15T17:00:00.000Z",
      created_at: "2026-07-01T15:04:05.000Z",
    }).test).toBe(false);
    const source = readFileSync("src/app/api/crm/concierge-webhook/test/route.ts", "utf8");
    expect(source).not.toMatch(/crm_calendar_events|crm_quotes|allocate_805_quote_id|getSupabaseServiceClient|supabase/i);
  });
});
