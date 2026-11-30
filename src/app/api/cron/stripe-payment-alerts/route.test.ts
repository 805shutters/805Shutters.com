import { afterEach, it, expect, vi } from "vitest";
import { NextRequest } from "next/server";
const mocks = vi.hoisted(() => ({ deliver: vi.fn() }));
vi.mock("@/lib/crm/stripe-payment-alerts", () => ({ deliverStripePaymentAlerts: mocks.deliver }));
import { GET } from "./route";
afterEach(() => { vi.unstubAllEnvs(); vi.resetAllMocks(); });
it("rejects unauthenticated callers", async () => {
  vi.stubEnv("CRON_SECRET", "fixture");
  expect((await GET(new NextRequest("https://805.invalid/api/cron/stripe-payment-alerts"))).status).toBe(401);
  expect(mocks.deliver).not.toHaveBeenCalled();
});
it("does not drain queued alerts, including rows held for review", async () => {
  vi.stubEnv("CRON_SECRET", "fixture");
  const result = await GET(new NextRequest("https://805.invalid/api/cron/stripe-payment-alerts", { headers: { authorization: "Bearer fixture" } }));
  expect(result.status).toBe(200);
  expect(await result.json()).toMatchObject({ status: "event_driven", attempted: 0 });
  expect(mocks.deliver).not.toHaveBeenCalled();
});
