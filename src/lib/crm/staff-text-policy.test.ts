import { describe, expect, it } from "vitest";
import {
  DEFAULT_STAFF_TEXT_CAP,
  DEFAULT_STAFF_TEXT_GOLIVE_AT,
  PRE_SALE_EVENT,
  ORDER_EVENT,
  DEPOSIT_EVENT,
  SHIPPING_EVENT,
  STAFF_DIGEST_EVENT,
  STAFF_TEXT_STAGES,
  buildStaffTextPlan,
  decidePreSaleQuoteReminder,
  decideStageCheck,
  emptyStaffTextContext,
  isStaffTextRecipient,
  quoteWasSent,
  resolveStaffTextRecipients,
  staffDigestText,
  staffTextAlertsEnabled,
  staffTextCap,
  staffTextGoLiveAt,
  staffTextStage,
  type CustomerIdentity,
  type NormalizedQuote,
  type StaffTextCandidate,
  type StaffTextContext,
} from "./staff-text-policy";

const JOB_A = "00000000-0000-4000-8000-000000000001";
const JOB_B = "00000000-0000-4000-8000-000000000002";
const QUOTE_A = "00000000-0000-4000-8000-000000000011";
const QUOTE_B = "00000000-0000-4000-8000-000000000012";
const PHONE = "+18055550100";
const ENV = { MIKE_805_SALES_SMS_NUMBER: "+18055550101", JESSICA_805_SALES_SMS_NUMBER: "+18055550102" };

function identity(phone: string, jobId = JOB_A): CustomerIdentity {
  return { phones: [phone], emails: [], jobIds: [jobId], nameAddress: null };
}

function candidate(patch: Partial<StaffTextCandidate> = {}): StaffTextCandidate {
  return {
    jobId: JOB_A,
    quoteId: QUOTE_A,
    customer: "Ada Lovelace",
    jobNumber: "805-100",
    eventType: PRE_SALE_EVENT,
    openHours: 25,
    openedAt: "2026-11-30T18:00:00.000Z",
    ...patch,
  };
}

function context(patch: Partial<StaffTextContext> = {}): StaffTextContext {
  return {
    ...emptyStaffTextContext(),
    historyLoaded: true,
    paymentsLoaded: true,
    bookkeepingLoaded: true,
    intakeLoaded: true,
    vendorLoaded: true,
    noticesLoaded: true,
    jobs: [{ jobId: JOB_A, phone: "8055550100", email: null, customerName: "Ada Lovelace", address: null, depositPaid: 0 }],
    ...patch,
  };
}

function quote(patch: Partial<NormalizedQuote> = {}): NormalizedQuote {
  return { quoteId: QUOTE_A, jobId: JOB_A, sentAt: null, sentVia: null, status: "draft", phone: "8055550100", ...patch };
}

describe("staff text kill switch, cap, and recipients", () => {
  it("stays off unless the flag is the exact string true", () => {
    expect(staffTextAlertsEnabled({})).toBe(false);
    expect(staffTextAlertsEnabled({ STAFF_TEXT_ALERTS_ENABLED: "false" })).toBe(false);
    expect(staffTextAlertsEnabled({ STAFF_TEXT_ALERTS_ENABLED: "TRUE" })).toBe(false);
    expect(staffTextAlertsEnabled({ STAFF_TEXT_ALERTS_ENABLED: " true " })).toBe(true);
  });

  it("caps a run at 3 texts unless a small number is configured", () => {
    expect(staffTextCap({})).toBe(DEFAULT_STAFF_TEXT_CAP);
    expect(staffTextCap({ STAFF_TEXT_ALERTS_MAX_PER_RUN: "nope" })).toBe(3);
    expect(staffTextCap({ STAFF_TEXT_ALERTS_MAX_PER_RUN: "1" })).toBe(1);
    expect(staffTextCap({ STAFF_TEXT_ALERTS_MAX_PER_RUN: "100" })).toBe(20);
  });

  it("treats PAUSED and any non-phone as disabled and never selects a customer", () => {
    expect(resolveStaffTextRecipients({ MIKE_805_SALES_SMS_NUMBER: "PAUSED", JESSICA_805_SALES_SMS_NUMBER: "PAUSED" })).toEqual({ phones: [], disabled: true });
    expect(resolveStaffTextRecipients({ MIKE_805_SALES_SMS_NUMBER: "PAUSED", JESSICA_805_SALES_SMS_NUMBER: "8055550102" }).phones).toEqual(["+18055550102"]);
    expect(isStaffTextRecipient("+18055550199", ENV)).toBe(false);
    expect(isStaffTextRecipient(ENV.MIKE_805_SALES_SMS_NUMBER, ENV)).toBe(true);
    expect(isStaffTextRecipient(ENV.JESSICA_805_SALES_SMS_NUMBER, ENV)).toBe(true);
  });

  it("defaults go-live to the 6:00 PM Pacific backlog run", () => {
    expect(staffTextGoLiveAt({})).toBe(DEFAULT_STAFF_TEXT_GOLIVE_AT);
    expect(DEFAULT_STAFF_TEXT_GOLIVE_AT).toBe("2026-11-29T02:00:00.000Z");
  });
});

describe("pre-sale quote reminder", () => {
  it("records a send from either channel", () => {
    expect(quoteWasSent({ sentAt: "2026-01-01T00:00:00.000Z" })).toBe(true);
    expect(quoteWasSent({ sentVia: "sms" })).toBe(true);
    expect(quoteWasSent({ sentVia: "email" })).toBe(true);
    expect(quoteWasSent({ sentVia: "both" })).toBe(true);
    expect(quoteWasSent({ status: "sent" })).toBe(true);
    expect(quoteWasSent({ attempts: [{ channel: "sms", state: "sent" }] })).toBe(true);
    expect(quoteWasSent({ attempts: [{ channel: "email", state: "failed" }] })).toBe(false);
    expect(quoteWasSent({ status: "draft" })).toBe(false);
  });

  it("does not text when an earlier quote was sent and a new one was not", () => {
    const decision = decidePreSaleQuoteReminder({
      candidate: identity(PHONE, JOB_B),
      candidateSent: false,
      alreadyAlerted: false,
      history: [{ identity: identity(PHONE, JOB_A), sent: true }],
    });
    expect(decision.action).toBe("suppress");
    const plan = buildStaffTextPlan({
      enabled: true,
      recipients: [ENV.MIKE_805_SALES_SMS_NUMBER],
      cap: 3,
      goLiveAt: "2020-01-01T00:00:00.000Z",
      candidates: [candidate({ jobId: JOB_B, quoteId: QUOTE_B, openedAt: "2026-12-01T00:00:00.000Z" })],
      context: context({
        jobs: [
          { jobId: JOB_A, phone: PHONE, email: null, customerName: "Ada", address: null, depositPaid: 0 },
          { jobId: JOB_B, phone: "(805) 555-0100", email: null, customerName: "Ada", address: null, depositPaid: 0 },
        ],
        quotes: [quote({ quoteId: QUOTE_A, jobId: JOB_A, sentAt: "2026-01-02T00:00:00.000Z", sentVia: "email" }), quote({ quoteId: QUOTE_B, jobId: JOB_B, status: "draft" })],
      }),
    });
    expect(plan.send).toEqual([]);
    expect(plan.suppressed).toBe(1);
  });

  it("texts once for a customer with zero sends and then stays deduped", () => {
    const first = decidePreSaleQuoteReminder({
      candidate: identity(PHONE),
      candidateSent: false,
      alreadyAlerted: false,
      history: [{ identity: identity(PHONE), sent: false }],
    });
    expect(first.action).toBe("text");
    const shared = {
      enabled: true,
      recipients: [ENV.MIKE_805_SALES_SMS_NUMBER, ENV.JESSICA_805_SALES_SMS_NUMBER],
      cap: 3,
      goLiveAt: "2020-01-01T00:00:00.000Z",
      candidates: [
        candidate({ openedAt: "2026-12-01T00:00:00.000Z" }),
        candidate({ jobId: JOB_B, quoteId: QUOTE_B, jobNumber: "805-101", openedAt: "2026-12-02T00:00:00.000Z" }),
      ],
    };
    const open = buildStaffTextPlan({
      ...shared,
      context: context({
        jobs: [
          { jobId: JOB_A, phone: PHONE, email: null, customerName: "Ada", address: null, depositPaid: 0 },
          { jobId: JOB_B, phone: PHONE, email: null, customerName: "Ada", address: null, depositPaid: 0 },
        ],
        quotes: [quote({ status: "draft" }), quote({ quoteId: QUOTE_B, jobId: JOB_B, status: "draft" })],
      }),
    });
    expect(open.send.map((item) => item.jobId)).toEqual([JOB_A]);
    expect(open.suppressed + open.deduped).toBeGreaterThanOrEqual(1);
    const again = buildStaffTextPlan({
      ...shared,
      candidates: [candidate({ openedAt: "2026-12-03T00:00:00.000Z" })],
      context: context({
        sentAlerts: [{ jobId: JOB_A, eventType: PRE_SALE_EVENT, status: "sent" }],
      }),
    });
    expect(again.send).toEqual([]);
    expect(again.deduped).toBe(1);
  });
});

describe("post-sale stage registry", () => {
  it("documents every stage trigger, source, and what clears it", () => {
    expect(STAFF_TEXT_STAGES.map((stage) => stage.stage)).toEqual([
      "quote_not_sent",
      "deposit_missing",
      "order_not_entered",
      "shipping_unconfirmed",
    ]);
    const shipping = staffTextStage(SHIPPING_EVENT);
    expect(shipping?.sources.map((source) => `${source.id}:${source.availability}`)).toEqual([
      "shipping_notices:wired",
      "email_intake_shipped:wired",
      "inbox_live:stub",
    ]);
    expect(staffTextStage(DEPOSIT_EVENT)?.sources.every((source) => source.availability === "wired")).toBe(true);
    expect(staffTextStage(ORDER_EVENT)?.sources.every((source) => source.availability === "wired")).toBe(true);
  });

  it("clears when a source finds the item, texts when every source finished missing, and stays quiet on an error", () => {
    const stage = staffTextStage(DEPOSIT_EVENT)!;
    expect(decideStageCheck(stage, { job_deposit_paid: "found", ledger_payments: "missing" }).action).toBe("clear");
    expect(decideStageCheck(stage, { job_deposit_paid: "missing", ledger_payments: "missing" }).action).toBe("text");
    expect(decideStageCheck(stage, { job_deposit_paid: "missing", ledger_payments: "error" }).action).toBe("unverified");
    const shipping = staffTextStage(SHIPPING_EVENT)!;
    expect(decideStageCheck(shipping, { shipping_notices: "missing", email_intake_shipped: "missing", inbox_live: "unreachable" }).action).toBe("unverified");
    expect(decideStageCheck(shipping, { shipping_notices: "found", email_intake_shipped: "error", inbox_live: "unreachable" }).action).toBe("clear");
  });

  it("texts a sold order only when the recorded sources are missing", () => {
    const sold = quote({ status: "sold", soldAt: "2026-12-01T00:00:00.000Z", manufacturerOrderRef: null });
    const base = {
      enabled: true,
      recipients: ["+18055550101"],
      cap: 3,
      goLiveAt: "2020-01-01T00:00:00.000Z",
      candidates: [candidate({ eventType: ORDER_EVENT, openedAt: "2026-12-01T00:00:00.000Z" })],
    };
    expect(buildStaffTextPlan({ ...base, context: context({ quotes: [sold] }) }).send).toHaveLength(1);
    expect(buildStaffTextPlan({
      ...base,
      context: context({ quotes: [{ ...sold, manufacturerOrderRef: "PO-1" }] }),
    }).send).toEqual([]);
    expect(buildStaffTextPlan({
      ...base,
      context: context({ quotes: [sold], bookkeepingLoaded: false }),
    }).send).toEqual([]);
    expect(buildStaffTextPlan({
      ...base,
      context: context({ quotes: [sold], bookkeepingLoaded: false }),
    }).unverified).toHaveLength(1);
  });
});

describe("run cap, stale digest, and permanent dedupe", () => {
  const recipients = [ENV.MIKE_805_SALES_SMS_NUMBER, ENV.JESSICA_805_SALES_SMS_NUMBER];

  function freshJobs(count: number): StaffTextCandidate[] {
    return Array.from({ length: count }, (_, index) => candidate({
      jobId: `00000000-0000-4000-8000-${String(index + 1).padStart(12, "0")}`,
      quoteId: null,
      jobNumber: `805-${index + 1}`,
      openedAt: "2026-12-01T00:00:00.000Z",
    }));
  }

  it("never sends more texts than the cap, counting both recipients", () => {
    const jobs = freshJobs(5).map((item) => ({
      jobId: item.jobId,
      phone: `805555${String(1000 + Number(item.jobId.slice(-4))).slice(-4)}`,
      email: null,
      customerName: item.jobNumber,
      address: null,
      depositPaid: 0,
    }));
    const plan = buildStaffTextPlan({
      enabled: true,
      recipients,
      cap: 3,
      goLiveAt: "2020-01-01T00:00:00.000Z",
      candidates: freshJobs(5),
      context: context({ jobs, quotes: [] }),
    });
    expect(plan.send).toHaveLength(1);
    expect(plan.send.length * recipients.length).toBeLessThanOrEqual(3);
    const single = buildStaffTextPlan({
      enabled: true,
      recipients: [recipients[0]],
      cap: 3,
      goLiveAt: "2020-01-01T00:00:00.000Z",
      candidates: freshJobs(5),
      context: context({ jobs, quotes: [] }),
    });
    expect(single.send).toHaveLength(3);
  });

  it("rolls the pre-go-live backlog into one digest and does not text each row", () => {
    const stale = freshJobs(10).map((item) => ({ ...item, openedAt: "2026-11-01T00:00:00.000Z" }));
    const jobs = stale.map((item, index) => ({
      jobId: item.jobId,
      phone: `805555${String(2000 + index).slice(-4)}`,
      email: null,
      customerName: `Customer ${index}`,
      address: null,
      depositPaid: 0,
    }));
    const plan = buildStaffTextPlan({
      enabled: true,
      recipients,
      cap: 3,
      goLiveAt: DEFAULT_STAFF_TEXT_GOLIVE_AT,
      candidates: stale,
      context: context({ jobs, quotes: [] }),
    });
    expect(plan.send).toEqual([]);
    expect(plan.digest).toEqual({ total: 10, counts: { [PRE_SALE_EVENT]: 10 } });
    expect(staffDigestText(plan.digest!.counts)).toBe("805 REMINDER | Backlog before go-live: 10 quotes never sent. No individual texts for those.");
    const repeat = buildStaffTextPlan({
      enabled: true,
      recipients,
      cap: 3,
      goLiveAt: DEFAULT_STAFF_TEXT_GOLIVE_AT,
      candidates: stale,
      context: context({ jobs, quotes: [], sentAlerts: [{ jobId: null, eventType: STAFF_DIGEST_EVENT, status: "sent" }] }),
    });
    expect(repeat.digest).toBeNull();
    expect(repeat.send).toEqual([]);
  });

  it("treats an already-sent staff alert as permanent, including after the old 23 hour window", () => {
    const plan = buildStaffTextPlan({
      enabled: true,
      recipients: [recipients[0]],
      cap: 3,
      goLiveAt: "2020-01-01T00:00:00.000Z",
      candidates: [candidate({ eventType: ORDER_EVENT, openedAt: "2026-12-01T00:00:00.000Z" })],
      context: context({
        quotes: [quote({ status: "sold", soldAt: "2026-11-01T00:00:00.000Z" })],
        sentAlerts: [{ jobId: JOB_A, eventType: ORDER_EVENT, status: "sent" }],
      }),
    });
    expect(plan.send).toEqual([]);
    expect(plan.deduped).toBe(1);
    const sameCustomer = buildStaffTextPlan({
      enabled: true,
      recipients: [recipients[0]],
      cap: 3,
      goLiveAt: "2020-01-01T00:00:00.000Z",
      candidates: [candidate({ jobId: JOB_B, quoteId: QUOTE_B, openedAt: "2026-12-01T00:00:00.000Z" })],
      context: context({
        jobs: [
          { jobId: JOB_A, phone: PHONE, email: null, customerName: "Ada", address: null, depositPaid: 0 },
          { jobId: JOB_B, phone: PHONE, email: null, customerName: "Ada", address: null, depositPaid: 0 },
        ],
        quotes: [quote({ quoteId: QUOTE_B, jobId: JOB_B, status: "draft" })],
        sentAlerts: [{ jobId: JOB_A, eventType: PRE_SALE_EVENT, status: "sent" }],
      }),
    });
    expect(sameCustomer.send).toEqual([]);
    expect(sameCustomer.deduped).toBe(1);
  });

  it("sends nothing when the switch is off or both recipients are paused", () => {
    const ready = {
      recipients,
      cap: 3,
      goLiveAt: "2020-01-01T00:00:00.000Z",
      candidates: [candidate({ openedAt: "2026-12-01T00:00:00.000Z" })],
      context: context(),
    };
    expect(buildStaffTextPlan({ ...ready, enabled: false }).send).toEqual([]);
    expect(buildStaffTextPlan({ ...ready, enabled: true, recipients: [] }).send).toEqual([]);
  });
});
