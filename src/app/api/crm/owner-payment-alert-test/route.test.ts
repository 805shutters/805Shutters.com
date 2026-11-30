import { afterEach, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const mocks = vi.hoisted(() => ({ smoke: vi.fn(), db: {} }));
vi.mock("@/lib/supabase-server", () => ({ getSupabaseServiceClient: () => mocks.db }));
vi.mock("@/lib/crm/owner-payment-alert", () => ({
  OWNER_PAYMENT_ALERT_TEST_CONFIRM: "SEND_ONE_OWNER_TEST",
  OWNER_PAYMENT_ALERT_TO: "+18052985555",
  sendOwnerPaymentAlertSmoke: mocks.smoke,
}));
import { POST } from "./route";

afterEach(() => { vi.unstubAllEnvs(); vi.clearAllMocks(); });

function request(body: unknown, token = "fixture") {
  return new NextRequest("https://www.805shutters.com/api/crm/owner-payment-alert-test", {
    method: "POST",
    body: JSON.stringify(body),
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
  });
}

it("refuses an unconfirmed or unauthenticated call and does not text", async () => {
  vi.stubEnv("CRON_SECRET", "fixture");
  expect((await POST(request({ confirm: "SEND_ONE_OWNER_TEST", idempotencyKey: "mike-owner-alert-smoke-1" }, "nope"))).status).toBe(401);
  expect((await POST(request({ confirm: "send", idempotencyKey: "mike-owner-alert-smoke-1" }))).status).toBe(400);
  expect(mocks.smoke).not.toHaveBeenCalled();
});

it("asks for one smoke text and reports the owner number only", async () => {
  vi.stubEnv("CRON_SECRET", "fixture");
  mocks.smoke.mockResolvedValue({ status: "accepted", attempted: 1, sent: true });
  const response = await POST(request({ confirm: "SEND_ONE_OWNER_TEST", idempotencyKey: "mike-owner-alert-smoke-1", to: "+15555550100" }));
  expect(response.status).toBe(200);
  expect(mocks.smoke).toHaveBeenCalledWith(mocks.db, "mike-owner-alert-smoke-1");
  expect(await response.json()).toMatchObject({ sent: true, to: "+18052985555" });
});
