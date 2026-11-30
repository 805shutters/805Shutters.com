import { readFileSync } from "node:fs";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  OWNER_PAYMENT_ALERT_TO,
  buildOwnerPaymentAlertText,
  deliverManualOwnerPaymentAlert,
  isHandEnteredCashOrCheck,
  notifyHandEnteredOwnerPayment,
  sendOwnerPaymentAlertSmoke,
} from "./owner-payment-alert";

const sender = vi.fn();
beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("STRIPE_OWNER_ALERTS_ENABLED", "true");
  vi.stubEnv("STRIPE_PAYMENT_ALERT_TO", OWNER_PAYMENT_ALERT_TO);
  vi.stubEnv("TWILIO_ACCOUNT_SID", "ACfixture");
  vi.stubEnv("TWILIO_AUTH_TOKEN", "token");
  vi.stubEnv("TWILIO_FROM_PHONE", "+18055550199");
});
afterEach(() => vi.unstubAllEnvs());

it("names the customer, quote, amount, method, and balance, and never a customer phone", () => {
  const body = buildOwnerPaymentAlertText({
    method: "Check",
    amountCents: 17869,
    customer: "Earline\nCostello",
    reference: "805-0146",
    balanceCents: 0,
  });
  expect(body).toBe([
    "805 Shutters: Check payment received",
    "Customer: Earline Costello",
    "Ref: 805-0146",
    "Amount: $178.69",
    "Method: Check",
    "Balance left: $0.00",
  ].join("\n"));
  expect(body).not.toContain("+1");
});

it.each([
  [{ payment_type: "cash", external_source: null }, true],
  [{ payment_type: "check", external_source: "" }, true],
  [{ payment_type: "check", external_source: "payment_hub_check" }, true],
  [{ payment_type: "cash", external_source: "payment_hub_cash" }, true],
  [{ payment_type: "check", external_source: "stripe" }, false],
  [{ payment_type: "cash", external_source: "square" }, false],
  [{ payment_type: "check", external_source: "mercury" }, false],
  [{ payment_type: "check", external_source: "mts_805_bookkeeping" }, false],
  [{ payment_type: "zelle", external_source: null }, false],
  [{ payment_type: "credit_card", external_source: "stripe" }, false],
  [{ payment_type: "check", external_source: null, meta: { square_payment_id: "sq" } }, false],
  [{ payment_type: "cash", external_source: null, meta: { stripe_payment_intent_id: "pi" } }, false],
  [{ payment_type: "check", external_source: null, meta: { mercury_transaction_id: "tx" } }, false],
])("hand-entered cash or check only: %j -> %s", (payment, expected) => {
  expect(isHandEnteredCashOrCheck(payment)).toBe(expected);
});

it("sends one manual check text to Mike and does not send a Stripe ledger row", async () => {
  sender.mockResolvedValue({ sent: true, sid: "SMfixturefixturefixturefixturefixture" });
  const rows = new Map<string, Record<string, unknown>>([
    ["aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", { id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", quote_id: "quote-1", job_id: "job-1", payment_type: "check", amount: 178.69, external_source: null, meta: {} }],
  ]);
  const alerts: Record<string, unknown>[] = [];
  const db = {
    from: (table: string) => {
      const filters: Record<string, unknown> = {};
      let patch: Record<string, unknown> | null = null;
      const query = {
        select: () => query,
        eq: (key: string, value: unknown) => { filters[key] = value; return query; },
        upsert: () => ({ error: null }),
        update: (value: Record<string, unknown>) => { patch = value; return query; },
        maybeSingle: async () => {
          if (table === "crm_quote_bookkeeping_payments") return { data: rows.get(String(filters.id)), error: null };
          if (table === "crm_manual_payment_alerts") return { data: { id: "alert-1", status: patch?.status || "queued" }, error: null };
          if (table === "crm_quotes") return { data: { quote_number: "805-0146", customer_name: "Earline Costello", balance_due: 0 }, error: null };
          return { data: null, error: null };
        },
        then: (resolve: (value: unknown) => unknown) => Promise.resolve({ data: patch?.status === "sending" ? [{ id: "alert-1" }] : [], error: null }).then(resolve),
      };
      if (table === "crm_manual_payment_alerts" && patch) alerts.push(patch);
      return query;
    },
  };
  const paymentId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  const sent = await deliverManualOwnerPaymentAlert(db as never, paymentId, sender);
  expect(sent).toMatchObject({ status: "accepted", attempted: 1 });
  expect(sender).toHaveBeenCalledWith(expect.objectContaining({ to: OWNER_PAYMENT_ALERT_TO, ownerAlert: true }));
  expect(sender.mock.calls[0][0].body).toContain("Method: Check");
  expect(sender.mock.calls[0][0].body).toContain("Ref: 805-0146");
  sender.mockClear();
  expect(await notifyHandEnteredOwnerPayment(db as never, { id: paymentId, payment_type: "credit_card", external_source: "stripe" }, sender)).toMatchObject({ status: "skipped" });
  expect(sender).not.toHaveBeenCalled();
});

it("sends one labeled smoke text and the same key does not send a second", async () => {
  sender.mockResolvedValue({ sent: true, sid: "SMfixture" });
  let stored: Record<string, unknown> | null = null;
  const db = {
    from: () => ({
      insert: (row: Record<string, unknown>) => ({
        select: async () => stored ? { data: null, error: { code: "23505" } } : (stored = row, { data: [row], error: null }),
      }),
      update: () => ({ eq: () => ({ eq: async () => ({ error: null }) }) }),
    }),
  };
  const first = await sendOwnerPaymentAlertSmoke(db as never, "mike-owner-alert-smoke-1", sender);
  const second = await sendOwnerPaymentAlertSmoke(db as never, "mike-owner-alert-smoke-1", sender);
  expect(first).toMatchObject({ sent: true, status: "accepted", attempted: 1 });
  expect(second).toMatchObject({ sent: false, status: "already_sent", attempted: 0 });
  expect(sender).toHaveBeenCalledTimes(1);
  expect(sender.mock.calls[0][0]).toMatchObject({ to: OWNER_PAYMENT_ALERT_TO, ownerAlert: true });
  expect(sender.mock.calls[0][0].body).toContain("TEST");
  expect(sender.mock.calls[0][0].body).toContain("No customer was contacted");
});

it("keeps Square on the payment webhook and does not restore the removed polls", () => {
  const squareWebhook = readFileSync("src/app/api/webhooks/square/route.ts", "utf8");
  const squareFinance = readFileSync("src/lib/crm/square-finance.ts", "utf8");
  const squareAlerts = readFileSync("src/lib/crm/square-payment-alerts.ts", "utf8");
  const vercel = readFileSync("vercel.json", "utf8");
  const stripeCollection = readFileSync("src/lib/crm/stripe-collection.ts", "utf8");
  expect(squareWebhook).toContain("syncSquareFinance");
  expect(squareWebhook).toContain("after(");
  expect(squareFinance).toContain("deliverSquarePaymentAlerts");
  expect(squareAlerts).toContain(OWNER_PAYMENT_ALERT_TO);
  expect(vercel).not.toContain("stripe-payment-alerts");
  expect(vercel).not.toContain("square-payments");
  expect(stripeCollection).toContain('status === "recorded"');
  expect(stripeCollection).toContain("deliverStripePaymentAlerts");
});
