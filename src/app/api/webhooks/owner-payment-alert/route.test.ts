import { afterEach, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const mocks = vi.hoisted(() => ({
  db: { from: vi.fn() },
  stripe: vi.fn(),
  manual: vi.fn(),
}));
vi.mock("@/lib/supabase-server", () => ({ getSupabaseServiceClient: () => mocks.db }));
vi.mock("@/lib/crm/stripe-payment-alerts", () => ({ deliverStripePaymentAlerts: mocks.stripe }));
vi.mock("@/lib/crm/owner-payment-alert", () => ({ deliverManualOwnerPaymentAlert: mocks.manual }));
import { POST } from "./route";

const alertId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
afterEach(() => vi.clearAllMocks());

function request(body: unknown, secret = "fixture") {
  return new NextRequest("https://805.invalid/api/webhooks/owner-payment-alert", {
    method: "POST",
    body: JSON.stringify(body),
    headers: { "content-type": "application/json", "x-owner-alert-secret": secret },
  });
}

it("rejects a missing or wrong secret and does not send", async () => {
  vi.stubEnv("OWNER_PAYMENT_ALERT_WEBHOOK_SECRET", "fixture");
  expect((await POST(request({ kind: "stripe", alert_id: alertId }, "wrong"))).status).toBe(401);
  expect(mocks.stripe).not.toHaveBeenCalled();
  expect(mocks.manual).not.toHaveBeenCalled();
  vi.unstubAllEnvs();
});

it("wakes a hand-entered cash or check receipt without a phone from the body", async () => {
  vi.stubEnv("OWNER_PAYMENT_ALERT_WEBHOOK_SECRET", "fixture");
  mocks.manual.mockResolvedValue({ status: "accepted", attempted: 1 });
  const response = await POST(request({ kind: "manual", payment_id: alertId, to: "+15555550123" }));
  expect(response.status).toBe(200);
  expect(mocks.manual).toHaveBeenCalledWith(mocks.db, alertId);
  expect(mocks.stripe).not.toHaveBeenCalled();
  vi.unstubAllEnvs();
});

it("sends only the named new Stripe alert and leaves every other queued row alone", async () => {
  vi.stubEnv("OWNER_PAYMENT_ALERT_WEBHOOK_SECRET", "fixture");
  mocks.db.from.mockReturnValue({
    select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: { id: alertId, payment_intent_id: "pi_new", status: "queued" }, error: null }) }) }),
  });
  mocks.stripe.mockResolvedValue({ status: "processed", attempted: 1 });
  const response = await POST(request({ kind: "stripe", alert_id: alertId, to: "+15555550123" }));
  expect(response.status).toBe(200);
  expect(mocks.stripe).toHaveBeenCalledWith(mocks.db, undefined, { paymentIntentId: "pi_new" });
  expect(mocks.manual).not.toHaveBeenCalled();
  vi.unstubAllEnvs();
});

it("does not resend a Stripe alert that is no longer queued", async () => {
  vi.stubEnv("OWNER_PAYMENT_ALERT_WEBHOOK_SECRET", "fixture");
  mocks.db.from.mockReturnValue({
    select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: { id: alertId, payment_intent_id: "pi_old", status: "accepted" }, error: null }) }) }),
  });
  const response = await POST(request({ kind: "stripe", alert_id: alertId }));
  expect(await response.json()).toMatchObject({ status: "already_handled", attempted: 0 });
  expect(mocks.stripe).not.toHaveBeenCalled();
  vi.unstubAllEnvs();
});
