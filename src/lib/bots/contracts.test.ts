import { describe, expect, it } from "vitest";
import {
  BALANCE_WAIT_MS, BotMessageSchema, JobKeySchema, nextBalanceAction, replyMatches,
  StageSchema, STAGE_SPECIALIST, TransitionSchema, type BotMessage,
} from "./contracts";

const now = "2026-11-28T15:00:00Z";
const evidence = { record_id: "source-record", observed_at: now };
const money = { amount_cents: 12500, currency: "USD" };
const base = {
  version: 1, company: "805_shutters", message_id: "message-1", correlation_id: "workflow-1",
  causation_id: "source-event", idempotency_key: "job-cycle-action", occurred_at: now,
  job: { job_number: "805-A2K", side_mark: "Example 805-A2K" },
};
function msg(type: string, sender: string, recipient: string, payload: unknown) {
  return { ...base, type, sender, recipient, payload };
}
const question = msg("specialist_question", "concierge", "cfo", {
  stage: "installed", question: "Is the balance open?", deadline_at: "2026-11-28T15:05:00Z",
});
const write = msg("write_request", "email_intake", "crm_writer", {
  operation: "order", manufacturer_order_ref: "order-1", ordered_at: now, evidence,
});
const balance = msg("balance_open", "concierge", "cfo", {
  installed_at: "2026-11-27T15:00:00Z", checked_at: now, amount_due: money, ledger_record_id: "ledger-1",
});
const alert = msg("staff_alert", "concierge", "staff_alerts", {
  event_type: "specialist_empty", stage: "installed", question: "Is the balance open?",
  specialist: "cfo", reason: "empty", question_id: "question-1",
});
const examples = [
  question,
  msg("specialist_result", "cfo", "concierge", { status: "answered", answer: "Balance remains open.", evidence }),
  msg("fetch_request", "concierge", "fetch", { fields: ["stage", "payments"] }),
  msg("fetch_result", "fetch", "concierge", { status: "found", read_at: now, record: {
    stage: { name: "installed", entered_at: now },
    payments: { ledger_record_id: "ledger-1", as_of: now, amount_due: money, deposit_received: true, balance_paid: false },
  } }),
  write,
  msg("write_result", "crm_writer", "email_intake", { status: "recorded", record_id: "written-1", read_back: { record_id: "written-1", checked_at: now } }),
  msg("quote_draft_request", "quoter", "quote_builder", { priced_lines: [
    { line_id: "line-1", description: "Priced shutter", quantity: 2, unit_price: money, pricing_source: "catalog-price-1" },
  ] }),
  msg("quote_draft_result", "quote_builder", "quoter", { status: "draft", draft_quote_id: "draft-1" }),
  msg("ledger_event", "crm", "cfo", { event: "deposit_recorded", ledger_record_id: "ledger-1", recorded_at: now, amount_due: money }),
  balance,
  msg("payment_link_request", "cfo", "crm", { purpose: "balance", quote_id: "quote-1", expected_amount_due: money, ledger_record_id: "ledger-1" }),
  msg("payment_link_result", "crm", "cfo", { status: "created", crm_link_record_id: "official-link-1", amount: money }),
  msg("stage_handoff", "crm_writer", "concierge", { transition: { from: "shipped", to: "installed" }, evidence }),
  alert,
  msg("staff_delivery", "staff_alerts", "concierge", { alert_id: "alert-1", recipients: { mike: "accepted", jessica: "held" }, checked_at: now }),
];

describe("805 bot bus contracts", () => {
  it.each(examples)("accepts the $type contract", example => {
    expect(BotMessageSchema.parse(example)).toEqual(example);
  });

  it.each(["805-A2K", "805-0172", "805-0161-FUTURE", "805-0257A"])("preserves canonical job identity %s", job_number => {
    expect(JobKeySchema.parse({ ...base.job, job_number }).job_number).toBe(job_number);
  });
  it.each(["MTS-0172", "805-100", "805-a2k", " 805-A2K", "", "805-A2K;DROP"])("rejects invalid or noncanonical key %s", job_number => {
    expect(JobKeySchema.safeParse({ ...base.job, job_number }).success).toBe(false);
  });
  it("requires a side mark but preserves legitimate overrides", () => {
    expect(JobKeySchema.safeParse({ job_number: "805-A2K", side_mark: " " }).success).toBe(false);
    expect(JobKeySchema.parse({ job_number: "805-A2K", side_mark: "Factory override" }).side_mark).toBe("Factory override");
  });
  it("rejects the wrong company, versions, unknown fields and unknown message kinds", () => {
    for (const patch of [{ company: "mts" }, { version: 2 }, { token: "not-a-real-secret" }, { type: "send_quote" }, { type: "charge_card" }]) {
      expect(BotMessageSchema.safeParse({ ...question, ...patch }).success).toBe(false);
    }
  });

  it.each(StageSchema.options)("routes %s only to its responsible specialist", stage => {
    const payload = { stage, question: "What is the current status?", deadline_at: "2026-11-28T16:00:00Z" };
    expect(BotMessageSchema.safeParse(msg("specialist_question", "concierge", STAGE_SPECIALIST[stage], payload)).success).toBe(true);
    expect(BotMessageSchema.safeParse(msg("specialist_question", "concierge", "fetch", payload)).success).toBe(false);
  });
  it("does not grant Fetch writes, CFO quote writes or bots provider commands", () => {
    for (const mutation of [
      { ...write, sender: "fetch" }, { ...write, recipient: "quote_builder" },
      { ...examples[6], sender: "cfo" }, { ...examples[10], recipient: "staff_alerts" },
      { ...write, payload: { operation: "charge", amount: money } },
      { ...write, payload: { operation: "refund", amount: money } },
      { ...write, payload: { operation: "sql", sql: "update jobs" } },
    ]) expect(BotMessageSchema.safeParse(mutation).success).toBe(false);
  });
  it.each([
    { operation: "cost", cost: money, evidence },
    { operation: "shipping", shipment_ref: "shipment-1", shipped_at: now, evidence },
    { operation: "install", installed_at: now, evidence },
    { operation: "payment", ledger_record_id: "ledger-1", payment: money, received_at: now, evidence },
    { operation: "stage", transition: { from: "sold", to: "deposit" }, evidence },
    { operation: "payment_link", request_id: "request-1", crm_link_record_id: "link-1", evidence },
  ])("accepts evidenced $operation records without performing them", payload => {
    expect(BotMessageSchema.safeParse({ ...write, sender: "staff", payload }).success).toBe(true);
  });
  it("restricts write requests to each producer's job", () => {
    const install = { operation: "install", installed_at: now, evidence };
    expect(BotMessageSchema.safeParse({ ...write, sender: "installer", payload: install }).success).toBe(true);
    for (const sender of ["concierge", "cfo", "email_intake", "crm", "quote_builder"]) {
      expect(BotMessageSchema.safeParse({ ...write, sender, payload: install }).success).toBe(false);
    }
    const stage = { operation: "stage", transition: { from: "sold", to: "deposit" }, evidence };
    expect(BotMessageSchema.safeParse({ ...write, sender: "cfo", payload: stage }).success).toBe(true);
    expect(BotMessageSchema.safeParse({ ...write, sender: "cfo" }).success).toBe(false);
  });
  it("requires matching read-back before reporting a successful write", () => {
    const result = examples[5];
    expect(BotMessageSchema.safeParse({ ...result, payload: { status: "recorded", record_id: "written-1" } }).success).toBe(false);
    expect(BotMessageSchema.safeParse({ ...result, payload: { status: "recorded", record_id: "written-1", read_back: { record_id: "another-job", checked_at: now } } }).success).toBe(false);
  });
  it("rejects blank answers and empty successful Fetch results", () => {
    expect(BotMessageSchema.safeParse(msg("specialist_result", "cfo", "concierge", { status: "answered", answer: "  ", evidence })).success).toBe(false);
    expect(BotMessageSchema.safeParse(msg("fetch_result", "fetch", "concierge", { status: "found", read_at: now, record: {} })).success).toBe(false);
    expect(BotMessageSchema.safeParse(msg("fetch_result", "fetch", "concierge", { status: "not_found" })).success).toBe(true);
    expect(BotMessageSchema.safeParse(msg("fetch_result", "fetch", "concierge", { status: "found", read_at: now, record: { quote: null } })).success).toBe(true);
  });
  it.each([[], ["payments", "payments"], ["passwords"], ["customer_phone"]].map(fields => ({ fields })))("rejects unsafe Fetch fields $fields", ({ fields }) => {
    expect(BotMessageSchema.safeParse(msg("fetch_request", "cfo", "fetch", { fields })).success).toBe(false);
  });
  it("carries typed job facts and payment receipts for Writer read-back", () => {
    const record = {
      job: { record_id: "job-1", orders: [{ record_id: "order-1", manufacturer_order_ref: "factory-1", ordered_at: now }],
        costs: [{ record_id: "cost-1", cost: money }], shipments: [{ record_id: "shipment-1", shipment_ref: "tracking-1", shipped_at: now }],
        installation: { record_id: "install-1", installed_at: now },
        payment_links: [{ record_id: "reference-1", request_id: "request-1", crm_link_record_id: "official-link-1" }] },
      payments: { ledger_record_id: "ledger-1", as_of: now, amount_due: money, deposit_received: true, balance_paid: false,
        receipts: [{ record_id: "receipt-1", ledger_record_id: "ledger-1", payment: money, received_at: now }] },
    };
    expect(BotMessageSchema.safeParse(msg("fetch_result", "fetch", "crm_writer", { status: "found", read_at: now, record })).success).toBe(true);
    expect(BotMessageSchema.safeParse(msg("fetch_result", "fetch", "crm_writer", { status: "found", read_at: now, record: { payments: { ...record.payments, balance_paid: true } } })).success).toBe(false);
  });
  it.each(["empty", "error", "timeout"])("represents %s specialist failures with a staff alert", reason => {
    const result = { status: reason, ...(reason === "error" ? { detail: "Unavailable" } : {}) };
    expect(BotMessageSchema.safeParse(msg("specialist_result", "cfo", "concierge", result)).success).toBe(true);
    expect(BotMessageSchema.safeParse({ ...alert, payload: { ...alert.payload as object, reason } }).success).toBe(true);
  });
  it("requires every specialist failure detail and prohibits caller-selected recipients", () => {
    for (const field of ["stage", "question", "specialist", "reason", "question_id"]) {
      const payload = { ...alert.payload as Record<string, unknown> };
      delete payload[field];
      expect(BotMessageSchema.safeParse({ ...alert, payload }).success).toBe(false);
    }
    expect(BotMessageSchema.safeParse({ ...alert, payload: { ...alert.payload as object, to: "customer" } }).success).toBe(false);
    expect(BotMessageSchema.safeParse({ ...examples[14], payload: { alert_id: "a", checked_at: now, recipients: { mike: "delivered", customer: "delivered" } } }).success).toBe(false);
  });
  it("supports financial mismatch and unpaid staff events without leaking amounts", () => {
    expect(BotMessageSchema.safeParse(msg("staff_alert", "cfo", "staff_alerts", { event_type: "financial_mismatch", stage: "deposit", ledger_record_id: "ledger-1", reason: "amount" })).success).toBe(true);
    const payload = { event_type: "balance_unpaid", stage: "installed", balance_open_id: "open-1", checked_at: now };
    expect(BotMessageSchema.safeParse(msg("staff_alert", "concierge", "staff_alerts", payload)).success).toBe(true);
    expect(BotMessageSchema.safeParse(msg("staff_alert", "concierge", "staff_alerts", { ...payload, amount_due: money })).success).toBe(false);
  });
  it.each([-1, 0.01, Number.MAX_SAFE_INTEGER + 1, Infinity, NaN, "12500", 0])("rejects invalid open amount %s", amount_cents => {
    expect(BotMessageSchema.safeParse({ ...balance, payload: { ...balance.payload as object, amount_due: { amount_cents, currency: "USD" } } }).success).toBe(false);
  });
  it("rejects wrong currency, premature BALANCE OPEN and expired question deadlines", () => {
    expect(BotMessageSchema.safeParse({ ...balance, payload: { ...balance.payload as object, amount_due: { ...money, currency: "EUR" } } }).success).toBe(false);
    expect(BotMessageSchema.safeParse({ ...balance, payload: { ...balance.payload as object, checked_at: "2026-11-28T14:59:59Z" } }).success).toBe(false);
    expect(BotMessageSchema.safeParse({ ...question, payload: { ...question.payload as object, deadline_at: now } }).success).toBe(false);
  });
  it("restricts quote output to drafts and requires priced input", () => {
    expect(BotMessageSchema.safeParse({ ...examples[6], payload: { priced_lines: [] } }).success).toBe(false);
    expect(BotMessageSchema.safeParse({ ...examples[7], payload: { status: "sent", draft_quote_id: "q" } }).success).toBe(false);
    const line = { line_id: "line-1", description: "Shutter", quantity: 1, unit_price: money, pricing_source: "catalog" };
    expect(BotMessageSchema.safeParse({ ...examples[6], payload: { priced_lines: [line, line] } }).success).toBe(false);
  });
  it("allows only adjacent stage handoffs", () => {
    StageSchema.options.slice(0, -1).forEach((from, index) => {
      expect(TransitionSchema.safeParse({ from, to: StageSchema.options[index + 1] }).success).toBe(true);
    });
    for (const transition of [{ from: "quote", to: "installed" }, { from: "sold", to: "quote" }, { from: "balance_paid", to: "installed" }]) {
      expect(TransitionSchema.safeParse(transition).success).toBe(false);
    }
  });
  it("requires elapsed approved gap limits and disallows extra installed-stage nudges", () => {
    const payload = { event_type: "stage_gap", stage: "ordered", entered_at: "2026-11-27T15:00:00Z", checked_at: now, limit_hours: 24 };
    expect(BotMessageSchema.safeParse(msg("staff_alert", "concierge", "staff_alerts", payload)).success).toBe(true);
    for (const patch of [{ limit_hours: 25 }, { limit_hours: 0 }, { stage: "installed" }, { stage: "balance_paid" }]) {
      expect(BotMessageSchema.safeParse(msg("staff_alert", "concierge", "staff_alerts", { ...payload, ...patch })).success).toBe(false);
    }
  });
});

describe("reply correlation", () => {
  const request = BotMessageSchema.parse(question);
  const reply = BotMessageSchema.parse({ ...examples[1], causation_id: request.message_id, message_id: "reply-1" });
  it("accepts the same workflow, job and specialist", () => expect(replyMatches(request, reply)).toBe(true));
  it("rejects cross-job, cross-side-mark, wrong specialist and unrelated replies", () => {
    for (const patch of [
      { job: { ...base.job, job_number: "805-0172" } }, { job: { ...base.job, side_mark: "Other" } },
      { correlation_id: "other-flow" }, { causation_id: "other-question" }, { sender: "quote_builder" },
    ]) expect(replyMatches(request, { ...reply, ...patch } as BotMessage)).toBe(false);
  });
  it("requires Fetch to return precisely the requested fields", () => {
    const read = BotMessageSchema.parse(examples[2]);
    const found = BotMessageSchema.parse({ ...examples[3], causation_id: read.message_id });
    expect(replyMatches(read, found)).toBe(true);
    const partial = BotMessageSchema.parse({ ...examples[3], causation_id: read.message_id, payload: { status: "found", read_at: now, record: { stage: { name: "installed", entered_at: now } } } });
    expect(replyMatches(read, partial)).toBe(false);
  });
});

describe("exactly two installed-balance actions", () => {
  const installed = Date.parse("2026-10-31T14:00:00Z"); // Crosses Pacific fall-back.
  const at = (elapsed: number) => new Date(installed + elapsed).toISOString();
  const state = { stage: "installed" as const, installed_at: at(0), checked_at: at(0), amount_due: { amount_cents: 100, currency: "USD" as const }, balance_open_at: null as string | null, staff_alerted: false };
  it("waits 24 elapsed hours across DST before the sole BALANCE OPEN", () => {
    expect(nextBalanceAction({ ...state, checked_at: at(BALANCE_WAIT_MS - 1) })).toBe("none");
    expect(nextBalanceAction({ ...state, checked_at: at(BALANCE_WAIT_MS) })).toBe("balance_open");
  });
  it("waits another full 24 hours after a delayed first action", () => {
    const balance_open_at = at(30 * 3_600_000);
    expect(nextBalanceAction({ ...state, balance_open_at, checked_at: at(48 * 3_600_000) })).toBe("none");
    expect(nextBalanceAction({ ...state, balance_open_at, checked_at: at(54 * 3_600_000) })).toBe("staff_alert");
  });
  it("does not repeat a held/sent alert or nudge a paid job", () => {
    const late = { ...state, checked_at: at(100 * BALANCE_WAIT_MS), balance_open_at: at(BALANCE_WAIT_MS) };
    expect(nextBalanceAction({ ...late, staff_alerted: true })).toBe("none");
    expect(nextBalanceAction({ ...late, amount_due: { ...state.amount_due, amount_cents: 0 } })).toBe("none");
    expect(nextBalanceAction({ ...late, stage: "balance_paid" })).toBe("none");
    expect(nextBalanceAction({ ...late, stage: "shipped" })).toBe("none");
  });
  it("fails closed for missing amounts and impossible timer history", () => {
    expect(() => nextBalanceAction({ ...state, amount_due: undefined } as never)).toThrow();
    expect(() => nextBalanceAction({ ...state, staff_alerted: true })).toThrow();
    expect(() => nextBalanceAction({ ...state, checked_at: at(2 * BALANCE_WAIT_MS), balance_open_at: at(1) })).toThrow();
    expect(() => nextBalanceAction({ ...state, checked_at: at(BALANCE_WAIT_MS), balance_open_at: at(2 * BALANCE_WAIT_MS) })).toThrow();
  });
});
