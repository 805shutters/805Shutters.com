import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { POST } from "@/app/api/crm/email-intake/route";
import { orderCogsAlreadyApplied, orderCogsNaturalKey } from "@/lib/crm/order-cogs";
import {
  handleEmailIntake,
  parseEmailIntakeBody,
  quoteMatchesJobNumber,
  type EmailIntakeDeps,
  type EmailIntakeStore,
  type IntakeEvent,
  type IntakeJob,
  type PlannedWrite,
} from "./email-intake";

const TOKEN = "email-intake-test-token";
const QUOTE = "11111111-1111-4111-8111-111111111111";
const OTHER = "22222222-2222-4222-8222-222222222222";
const JOB = "33333333-3333-4333-8333-333333333333";
const ENTRY = "44444444-4444-4444-8444-444444444444";
const DRAFT = "55555555-5555-4555-8555-555555555555";

function request(body: unknown, token: string | null = TOKEN, url = "https://www.805shutters.com/api/crm/email-intake/") {
  return new NextRequest(url, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify(body),
  });
}

function job(overrides: Partial<IntakeJob> = {}): IntakeJob {
  return {
    quoteId: QUOTE,
    jobId: JOB,
    quoteNumber: "805-0172",
    sideMark: "Ng 805-0172",
    customerName: "Ada Ng",
    quoteTotal: 2000,
    soldAt: "2026-11-01T12:00:00.000Z",
    quoteStatus: "sold",
    jobStatus: "sold",
    orderedAt: null,
    receivedAt: null,
    manufacturerName: null,
    manufacturerOrderRef: null,
    materialsCost: 0,
    quoteMeta: {},
    jobMeta: {},
    bookkeeping: null,
    vendorDrafts: [],
    shippingNotices: [],
    orderCogsEmails: [],
    ...overrides,
  };
}

function createStore(jobs: IntakeJob[]) {
  const events: IntakeEvent[] = [];
  const activities: Record<string, unknown>[] = [];
  function target(write: PlannedWrite) {
    if (write.table === "crm_jobs") return jobs.find((item) => item.jobId === write.key.id) ?? null;
    if (write.table === "crm_quote_bookkeeping_entries") {
      return jobs.find((item) => item.bookkeeping?.id === write.key.id || item.quoteId === write.key.quote_id) ?? null;
    }
    if (write.table === "crm_vendor_order_drafts") {
      return jobs.find((item) => item.vendorDrafts.some((draft) => draft.id === write.key.id)) ?? null;
    }
    return jobs.find((item) => item.quoteId === write.key.id) ?? jobs[0] ?? null;
  }
  const store: EmailIntakeStore = {
    async findEvent(messageId) {
      return events.find((event) => event.messageId === messageId) ?? null;
    },
    async insertEvent(row) {
      const existing = events.find((event) => event.messageId === row.messageId);
      if (existing) return { inserted: false, existing };
      const saved = { messageId: row.messageId, httpStatus: row.httpStatus, result: row.result };
      events.push(saved);
      return { inserted: true };
    },
    async findByJobNumber(jobNumber) {
      return jobs.filter((item) => quoteMatchesJobNumber(item, jobNumber));
    },
    async findByQuoteId(quoteId) {
      return jobs.find((item) => item.quoteId === quoteId) ?? null;
    },
    async apply(writes) {
      for (const write of writes) {
        const columns = write.columns;
        if (write.table === "crm_activity_events") {
          activities.push(columns);
          continue;
        }
        const current = target(write);
        if (!current) throw new Error(`Missing ${write.table}`);
        if (write.table === "crm_quotes") {
          if ("status" in columns) current.quoteStatus = String(columns.status);
          if ("ordered_at" in columns) current.orderedAt = String(columns.ordered_at);
          if ("received_at" in columns) current.receivedAt = String(columns.received_at);
          if ("manufacturer_name" in columns) current.manufacturerName = String(columns.manufacturer_name);
          if ("manufacturer_order_ref" in columns) current.manufacturerOrderRef = String(columns.manufacturer_order_ref);
          if ("materials_cost" in columns) current.materialsCost = Number(columns.materials_cost);
          if ("meta" in columns) current.quoteMeta = columns.meta as IntakeJob["quoteMeta"];
        } else if (write.table === "crm_jobs") {
          if ("status" in columns) current.jobStatus = String(columns.status);
          if ("meta" in columns) current.jobMeta = columns.meta as IntakeJob["jobMeta"];
        } else if (write.table === "crm_quote_bookkeeping_entries" && write.action === "insert") {
          current.bookkeeping = {
            id: ENTRY,
            cogsAmount: Number(columns.cogs_amount),
            manufacturerName: String(columns.manufacturer_name),
            manufacturerOrderRef: columns.manufacturer_order_ref ? String(columns.manufacturer_order_ref) : null,
            meta: columns.meta as IntakeJob["quoteMeta"],
          };
        } else if (write.table === "crm_quote_bookkeeping_entries" && current.bookkeeping) {
          current.bookkeeping.cogsAmount = Number(columns.cogs_amount);
          current.bookkeeping.manufacturerName = String(columns.manufacturer_name);
          if ("manufacturer_order_ref" in columns) current.bookkeeping.manufacturerOrderRef = String(columns.manufacturer_order_ref);
          current.bookkeeping.meta = columns.meta as IntakeJob["quoteMeta"];
        } else if (write.table === "crm_vendor_order_drafts") {
          const draft = current.vendorDrafts.find((item) => item.id === write.key.id);
          if (!draft) throw new Error("Missing draft");
          if ("manufacturer_order_ref" in columns) draft.manufacturerOrderRef = String(columns.manufacturer_order_ref);
          if ("confirmed_at" in columns) draft.confirmedAt = String(columns.confirmed_at);
          if ("status" in columns) draft.status = String(columns.status);
        } else if (write.table === "crm_shipping_notices" && write.action === "insert") {
          current.shippingNotices.push({
            manufacturer: String(columns.manufacturer),
            orderRef: String(columns.order_ref),
            poNumber: columns.po_number ? String(columns.po_number) : null,
            shipDate: columns.ship_date ? String(columns.ship_date) : null,
            carrier: columns.carrier ? String(columns.carrier) : null,
            tracking: columns.tracking ? String(columns.tracking) : null,
            eta: columns.eta ? String(columns.eta) : null,
            gmailMessageId: columns.gmail_message_id ? String(columns.gmail_message_id) : null,
          });
        } else if (write.table === "crm_shipping_notices") {
          const notice = current.shippingNotices.find((item) => item.manufacturer === write.key.manufacturer && item.orderRef === write.key.order_ref);
          if (!notice) throw new Error("Missing notice");
          if ("carrier" in columns) notice.carrier = String(columns.carrier);
          if ("tracking" in columns) notice.tracking = String(columns.tracking);
          if ("ship_date" in columns) notice.shipDate = String(columns.ship_date);
          if ("eta" in columns) notice.eta = String(columns.eta);
        } else if (write.table === "crm_order_cogs_emails") {
          current.orderCogsEmails.push({
            gmailMessageId: String(columns.gmail_message_id),
            extractedOrderNumber: String(columns.extracted_order_number),
            appliedAt: String(columns.applied_at),
            matchStatus: String(columns.match_status),
            matchedQuoteId: String(columns.matched_quote_id),
            matchedJobId: String(columns.matched_job_id),
          });
        }
      }
    },
  };
  return { store, events, activities, jobs };
}

function deps(store: EmailIntakeStore, at = "2026-11-28T16:00:00.000Z"): EmailIntakeDeps {
  return { now: () => new Date(at), env: { EMAIL_INTAKE_BOT_TOKEN: TOKEN }, store };
}

const confirmed = {
  message_id: "msg-1",
  type: "ORDER_CONFIRMED",
  job_number: "805-0172",
  manufacturer: "Norman",
  order_ref: "PO-100",
  dates: { ordered_at: "2026-11-20T15:00:00.000Z" },
};

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("POST /api/crm/email-intake auth", () => {
  it("returns 503 when the bot token is unset", async () => {
    vi.stubEnv("EMAIL_INTAKE_BOT_TOKEN", "");
    const response = await POST(request(confirmed, TOKEN));
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({ error: "Email intake token is not configured." });
  });

  it("returns 401 for a mismatched token and does not let the Quoter token through", async () => {
    vi.stubEnv("EMAIL_INTAKE_BOT_TOKEN", TOKEN);
    vi.stubEnv("QUOTER_SERVICE_TOKEN", "quoter-token");
    expect((await POST(request(confirmed, "wrong-token"))).status).toBe(401);
    expect((await POST(request(confirmed, null))).status).toBe(401);
    const blocked = await POST(request(confirmed, "quoter-token"));
    expect(blocked.status).toBe(403);
    const allowed = await POST(request({ message_id: "msg-1" }, TOKEN));
    expect(allowed.status).toBe(400);
  });
});

describe("email intake validation", () => {
  it("rejects an incomplete or mistyped body", () => {
    expect(parseEmailIntakeBody(null).ok).toBe(false);
    expect(parseEmailIntakeBody({ message_id: "m", type: "COST" })).toMatchObject({ ok: false });
    expect(parseEmailIntakeBody({ ...confirmed, job_number: "805-100" })).toMatchObject({ ok: false });
    expect(parseEmailIntakeBody({ ...confirmed, type: "NOPE" })).toMatchObject({ ok: false });
    expect(parseEmailIntakeBody({ ...confirmed, type: "COST" })).toMatchObject({ ok: false });
    expect(parseEmailIntakeBody({ ...confirmed, manufacturer: "Acme" })).toMatchObject({ ok: false });
    expect(parseEmailIntakeBody({ ...confirmed, dry_run: "true" })).toMatchObject({ ok: false });
    expect(parseEmailIntakeBody({ ...confirmed, type: "CUSTOMER_EMAIL" })).toMatchObject({ ok: false });
    expect(parseEmailIntakeBody({ message_id: "m", type: "BACKORDER", quote_id: "not-a-uuid" })).toMatchObject({ ok: false });
  });

  it("accepts a legacy job number and a new quote id", () => {
    expect(parseEmailIntakeBody(confirmed).ok).toBe(true);
    expect(parseEmailIntakeBody({ ...confirmed, job_number: "805-A2K" }).ok).toBe(true);
    expect(parseEmailIntakeBody({ ...confirmed, job_number: "Kingi 805-W1C" })).toMatchObject({ ok: true, value: { jobNumber: "805-W1C" } });
    expect(parseEmailIntakeBody({ ...confirmed, job_number: "805-A1B and 805-B2C" }).ok).toBe(false);
    expect(quoteMatchesJobNumber({ quoteNumber: null, sideMark: "Ng 805-0172" }, "805-0172")).toBe(true);
    expect(quoteMatchesJobNumber({ quoteNumber: "805-W1C", sideMark: "Kingi, Ada" }, "805-W1C")).toBe(true);
    expect(quoteMatchesJobNumber({ quoteNumber: null, sideMark: "Kingi, Ada" }, "805-W1C")).toBe(false);
    expect(quoteMatchesJobNumber({ quoteNumber: null, sideMark: "Kingi 805-W1C" }, "805-W1C")).toBe(true);
    expect(quoteMatchesJobNumber({ quoteNumber: "805-0999", sideMark: null }, "805-0172")).toBe(false);
  });
});

describe("email intake matching", () => {
  it("matches a job number or a quote id, and rejects disagreement, ambiguity, and misses", async () => {
    const primary = job();
    const second = job({ quoteId: OTHER, jobId: "66666666-6666-4666-8666-666666666666", quoteNumber: "805-0172", sideMark: "Lee 805-0172" });
    const named = job({
      quoteId: "77777777-7777-4777-8777-777777777777",
      quoteNumber: "805-0999",
      sideMark: null,
      customerName: "805-0172",
    });
    const ambiguous = createStore([primary, second, named]);
    const missed = await handleEmailIntake(request({ ...confirmed, job_number: "805-0888" }), deps(ambiguous.store));
    expect(missed.status).toBe(422);
    const many = await handleEmailIntake(request({ ...confirmed, message_id: "msg-many" }), deps(ambiguous.store));
    expect(many.status).toBe(409);
    expect(await many.json()).toMatchObject({ reason: "job_number matches more than one job." });

    const single = createStore([primary, named]);
    const byNumber = await handleEmailIntake(request(confirmed), deps(single.store));
    expect(byNumber.status).toBe(200);
    expect((await byNumber.json()).quote_id).toBe(QUOTE);
    const byQuote = await handleEmailIntake(request({
      message_id: "msg-quote",
      type: "BACKORDER",
      quote_id: QUOTE,
    }), deps(single.store));
    expect(byQuote.status).toBe(200);
    expect((await byQuote.json()).job_number).toBe("805-0172");
    const otherNumber = job({
      quoteId: OTHER,
      jobId: "66666666-6666-4666-8666-666666666666",
      quoteNumber: "805-0188",
      sideMark: "Lee 805-0188",
    });
    const disagree = await handleEmailIntake(request({ ...confirmed, message_id: "msg-disagree", quote_id: OTHER }), deps(createStore([primary, otherNumber]).store));
    expect(disagree.status).toBe(409);
    expect(await disagree.json()).toMatchObject({ reason: "job_number and quote_id do not refer to the same job." });
    const agree = await handleEmailIntake(request({ ...confirmed, message_id: "msg-agree", quote_id: QUOTE }), deps(createStore([primary]).store));
    expect(agree.status).toBe(200);
  });
});

describe("email intake behavior", () => {
  it("confirms an order on the quote columns and ignores the same manufacturer order number", async () => {
    const state = createStore([job({
      vendorDrafts: [{ id: DRAFT, manufacturer: "Norman", manufacturerOrderRef: null, confirmedAt: null, status: "review_ready" }],
    })]);
    const first = await handleEmailIntake(request(confirmed), deps(state.store));
    expect(first.status).toBe(200);
    expect(state.jobs[0]).toMatchObject({
      orderedAt: null,
      manufacturerName: null,
      manufacturerOrderRef: null,
      quoteStatus: "sold",
      jobStatus: "ordered",
    });
    expect(state.jobs[0].jobMeta.job_tracking).toMatchObject({ stage: "ordered" });
    expect(state.jobs[0].vendorDrafts[0]).toMatchObject({
      manufacturerOrderRef: "PO-100",
      confirmedAt: "2026-11-20T15:00:00.000Z",
      status: "order_confirmed",
    });
    const repeat = await handleEmailIntake(request({ ...confirmed, message_id: "msg-2" }), deps(state.store, "2026-11-29T16:00:00.000Z"));
    expect(repeat.status).toBe(200);
    expect(await repeat.json()).toMatchObject({ applied: false, reason: "Manufacturer order number is already recorded." });
    expect(state.jobs[0].orderedAt).toBeNull();
    expect(state.jobs[0].vendorDrafts[0].confirmedAt).toBe("2026-11-20T15:00:00.000Z");
  });

  it("returns 409 with the original result for a repeated message id", async () => {
    const state = createStore([job()]);
    const first = await handleEmailIntake(request(confirmed), deps(state.store));
    const original = await first.json();
    const again = await handleEmailIntake(request(confirmed), deps(state.store));
    expect(again.status).toBe(409);
    expect(await again.json()).toEqual(original);
    expect(state.events).toHaveLength(1);
  });

  it("records Sundance on its order row and does not replace another manufacturer", async () => {
    const state = createStore([job({
      manufacturerName: "Norman",
      manufacturerOrderRef: "PO-100",
      orderedAt: "2026-11-20T15:00:00.000Z",
      quoteStatus: "ordered",
      vendorDrafts: [{ id: DRAFT, manufacturer: "Sundance", manufacturerOrderRef: null, confirmedAt: null, status: "review_ready" }],
    })]);
    const response = await handleEmailIntake(request({
      ...confirmed,
      message_id: "msg-sun",
      manufacturer: "Sundance",
      order_ref: "SUN-9",
    }), deps(state.store));
    expect(response.status).toBe(200);
    expect(state.jobs[0].manufacturerName).toBe("Norman");
    expect(state.jobs[0].manufacturerOrderRef).toBe("PO-100");
    expect(state.jobs[0].vendorDrafts[0]).toMatchObject({
      manufacturerOrderRef: "SUN-9",
      confirmedAt: "2026-11-20T15:00:00.000Z",
      status: "order_confirmed",
    });
    const blocked = createStore([job({
      manufacturerName: "Norman",
      manufacturerOrderRef: "PO-100",
      orderedAt: "2026-11-01T00:00:00.000Z",
      quoteStatus: "ordered",
      jobStatus: "ordered",
      quoteMeta: { job_tracking: { stage: "ordered" } },
    })]);
    const missed = await handleEmailIntake(request({ ...confirmed, message_id: "msg-no-row", manufacturer: "Lotus", order_ref: "L-1" }), deps(blocked.store));
    expect((await missed.json()).applied).toBe(false);
    expect(blocked.jobs[0].manufacturerName).toBe("Norman");
  });

  it("does not move an installed quote backward when a confirmation arrives", async () => {
    const state = createStore([job({
      quoteStatus: "installed",
      jobStatus: "installed",
      quoteMeta: { job_tracking: { stage: "complete", note: "keep" } },
      vendorDrafts: [{ id: DRAFT, manufacturer: "Norman", manufacturerOrderRef: null, confirmedAt: null, status: "review_ready" }],
    })]);
    const response = await handleEmailIntake(request(confirmed), deps(state.store));
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.applied).toBe(true);
    expect(body.reason).toContain("not moved backward");
    expect(state.jobs[0].quoteStatus).toBe("installed");
    expect(state.jobs[0].jobStatus).toBe("installed");
    expect(state.jobs[0].orderedAt).toBeNull();
    expect(state.jobs[0].manufacturerName).toBeNull();
    expect(state.jobs[0].quoteMeta.job_tracking).toMatchObject({ stage: "complete", note: "keep" });
    expect(state.jobs[0].vendorDrafts[0].confirmedAt).toBe("2026-11-20T15:00:00.000Z");
  });

  it("records COST on the order-cogs columns and does not add a cost the cron already keyed", async () => {
    const cronKey = orderCogsNaturalKey("Norman", "PO-100");
    const seeded = createStore([job({
      bookkeeping: {
        id: ENTRY,
        cogsAmount: 80,
        manufacturerName: "Norman",
        manufacturerOrderRef: "PO-100",
        meta: { orderCogsOrderKeys: [cronKey] },
      },
      quoteMeta: { orderCogsOrderKeys: [cronKey] },
      materialsCost: 80,
    })]);
    const skipped = await handleEmailIntake(request({
      message_id: "msg-cost",
      type: "COST",
      job_number: "805-0172",
      manufacturer: "Norman",
      order_ref: "PO-100",
      cogs: 20,
    }), deps(seeded.store));
    expect(await skipped.json()).toMatchObject({ applied: false });
    expect(seeded.jobs[0].bookkeeping?.cogsAmount).toBe(80);

    const fresh = createStore([job()]);
    const saved = await handleEmailIntake(request({
      message_id: "msg-cost-new",
      type: "COST",
      job_number: "805-0172",
      manufacturer: "Sundance",
      order_ref: "SUN-1",
      cogs: 40.5,
    }), deps(fresh.store));
    expect(saved.status).toBe(200);
    expect(fresh.jobs[0].bookkeeping?.cogsAmount).toBe(40.5);
    expect(fresh.jobs[0].materialsCost).toBe(0);
    expect(fresh.jobs[0].quoteMeta).toEqual({});
    expect(fresh.jobs[0].bookkeeping?.meta.orderCogsOrderKeys).toEqual([orderCogsNaturalKey("Sundance", "SUN-1")]);
    expect(fresh.jobs[0].orderCogsEmails[0]).toMatchObject({
      gmailMessageId: "msg-cost-new",
      extractedOrderNumber: "SUN-1",
      matchStatus: "matched",
      matchedQuoteId: QUOTE,
    });
    expect(orderCogsAlreadyApplied({
      meta: fresh.jobs[0].bookkeeping?.meta,
      manufacturerName: "Sundance",
      manufacturerOrderRef: fresh.jobs[0].bookkeeping?.manufacturerOrderRef,
      cogsAmount: fresh.jobs[0].bookkeeping?.cogsAmount,
      manufacturer: "Sundance",
      orderNumber: "SUN-1",
      messageId: "a-different-gmail-id",
    })).toBe(true);
    const again = await handleEmailIntake(request({
      message_id: "msg-cost-again",
      type: "COST",
      job_number: "805-0172",
      manufacturer: "Sundance",
      order_ref: "SUN-1",
      cogs: 40.5,
    }), deps(fresh.store));
    expect((await again.json()).applied).toBe(false);
    expect(fresh.jobs[0].bookkeeping?.cogsAmount).toBe(40.5);
  });

  it("skips COST when an applied order-cogs email already has the order number", async () => {
    const state = createStore([job({
      materialsCost: 15,
      orderCogsEmails: [{
        gmailMessageId: "gmail-cron",
        extractedOrderNumber: "PO-100",
        appliedAt: "2026-11-01T00:00:00.000Z",
        matchStatus: "matched",
        matchedQuoteId: QUOTE,
        matchedJobId: JOB,
      }],
    })]);
    const response = await handleEmailIntake(request({
      message_id: "msg-email-row",
      type: "COST",
      job_number: "805-0172",
      manufacturer: "Norman",
      order_ref: "PO-100",
      cogs: 15,
    }), deps(state.store));
    expect((await response.json()).applied).toBe(false);
    expect(state.jobs[0].materialsCost).toBe(15);
    expect(state.jobs[0].orderCogsEmails).toHaveLength(1);
  });

  it("inserts a shipping notice and advances only a forward shipped stage", async () => {
    const state = createStore([job({ quoteStatus: "ordered", jobStatus: "ordered", quoteMeta: { job_tracking: { stage: "ordered" } } })]);
    const response = await handleEmailIntake(request({
      message_id: "msg-ship",
      type: "SHIPPED",
      job_number: "805-0172",
      manufacturer: "Onyx",
      order_ref: "OX-1",
      carrier: "UPS",
      tracking: "1Z999",
      dates: { ship_date: "2026-11-21", eta: "2026-11-28" },
    }), deps(state.store));
    expect(response.status).toBe(200);
    expect(state.jobs[0].shippingNotices[0]).toMatchObject({
      manufacturer: "Onyx",
      orderRef: "OX-1",
      carrier: "UPS",
      tracking: "1Z999",
      shipDate: "2026-11-21",
      eta: "2026-11-28",
      poNumber: "805-0172",
    });
    expect(state.jobs[0].jobMeta.job_tracking).toMatchObject({ stage: "shipped" });
    expect(state.jobs[0].quoteStatus).toBe("ordered");
    expect(state.jobs[0].quoteMeta).toEqual({ job_tracking: { stage: "ordered" } });

    const later = createStore([job({
      quoteStatus: "installed",
      jobStatus: "installed",
      quoteMeta: { job_tracking: { stage: "complete" } },
      shippingNotices: [{
        manufacturer: "Onyx",
        orderRef: "OX-1",
        poNumber: "805-0172",
        shipDate: "2026-11-21",
        carrier: "UPS",
        tracking: "1Z999",
        eta: "2026-11-28",
        gmailMessageId: "old",
      }],
    })]);
    const held = await handleEmailIntake(request({
      message_id: "msg-ship-late",
      type: "SHIPPED",
      job_number: "805-0172",
      manufacturer: "Onyx",
      order_ref: "OX-1",
      carrier: null,
      tracking: "NEVER",
    }), deps(later.store));
    expect((await held.json()).applied).toBe(false);
    expect(later.jobs[0].quoteMeta.job_tracking).toMatchObject({ stage: "complete" });
    expect(later.jobs[0].shippingNotices[0].tracking).toBe("1Z999");
  });

  it("marks delivery forward and logs the other notice types without sending", async () => {
    const state = createStore([job({ quoteStatus: "ordered", jobStatus: "ordered", quoteMeta: { job_tracking: { stage: "ordered" } } })]);
    const delivered = await handleEmailIntake(request({
      message_id: "msg-del",
      type: "DELIVERED",
      job_number: "805-0172",
      dates: { delivered_at: "2026-11-28T18:00:00.000Z" },
    }), deps(state.store));
    expect(delivered.status).toBe(200);
    expect(state.jobs[0].quoteStatus).toBe("ordered");
    expect(state.jobs[0].receivedAt).toBeNull();
    expect(state.jobs[0].jobMeta.job_tracking).toMatchObject({ stage: "shipped" });
    const installed = createStore([job({ quoteStatus: "installed", jobStatus: "installed", receivedAt: "2026-11-01T00:00:00.000Z" })]);
    const backward = await handleEmailIntake(request({
      message_id: "msg-del-late",
      type: "DELIVERED",
      job_number: "805-0172",
      dates: { delivered_at: "2026-11-28T18:00:00.000Z" },
    }), deps(installed.store));
    expect((await backward.json()).applied).toBe(false);
    expect(installed.jobs[0].quoteStatus).toBe("installed");
    expect(installed.jobs[0].receivedAt).toBe("2026-11-01T00:00:00.000Z");

    const backorder = await handleEmailIntake(request({ message_id: "msg-bo", type: "BACKORDER", job_number: "805-0172" }), deps(state.store));
    expect(await backorder.json()).toMatchObject({ applied: true, reason: "Backorder logged on the job. Status was not changed." });
    expect(state.jobs[0].quoteStatus).toBe("ordered");
    const contract = await handleEmailIntake(request({ message_id: "msg-cc", type: "CONTRACT_COPY", quote_id: QUOTE }), deps(state.store));
    expect(await contract.json()).toMatchObject({ documents: "logged_only", applied: true });
    const measure = await handleEmailIntake(request({ message_id: "msg-md", type: "MEASURE_DOC", quote_id: QUOTE }), deps(state.store));
    expect(await measure.json()).toMatchObject({ documents: "logged_only" });
    const email = await handleEmailIntake(request({
      message_id: "msg-mail",
      type: "CUSTOMER_EMAIL",
      job_number: "805-0172",
      thread_id: "thread-9",
      summary: "Customer asked about the ship date.",
    }), deps(state.store));
    expect(email.status).toBe(200);
    expect(state.activities).toEqual([expect.objectContaining({
      entity_type: "job",
      entity_id: JOB,
      action: "email_intake.customer_email",
      metadata: { message_id: "msg-mail", thread_id: "thread-9", summary: "Customer asked about the ship date." },
    })]);
    expect(JSON.stringify(state.activities)).not.toMatch(/send|twilio|resend/i);
  });

  it("returns the planned writes and does not write when dry_run is true", async () => {
    const state = createStore([job()]);
    const response = await handleEmailIntake(request({ ...confirmed, dry_run: true }), deps(state.store));
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.dry_run).toBe(true);
    expect(body.applied).toBe(false);
    expect(body.would_apply).toBe(true);
    expect(body.writes.map((write: PlannedWrite) => write.table)).toEqual(["crm_jobs"]);
    expect(body.writes.some((write: PlannedWrite) => write.table === "crm_quotes" || write.table === "sales_quotes")).toBe(false);
    expect(state.jobs[0].orderedAt).toBeNull();
    expect(state.events).toHaveLength(0);
  });
});

describe("email intake migration", () => {
  it("stays additive aside from widening the shipping manufacturer check", () => {
    const sql = readFileSync("supabase/migrations/20261129010000_crm_email_intake.sql", "utf8");
    expect(sql).toContain("crm_email_intake_events");
    expect(sql).toContain("force row level security");
    expect(sql).not.toMatch(/\bgrant\b/i);
    expect(sql).not.toMatch(/\brevoke\b/i);
    const source = readFileSync("src/lib/crm/email-intake.ts", "utf8");
    expect(source).not.toMatch(/\.rpc\s*\(/);
    expect(source).not.toMatch(/from\("crm_quotes"\)\.(update|insert|upsert|delete)/);
    expect(source).not.toMatch(/from\("sales_quotes"\)/);
    expect(sql).toContain("add column if not exists carrier");
    expect(sql).toContain("add column if not exists tracking");
    expect(sql).toContain("add column if not exists eta");
    expect(sql).not.toMatch(/drop table/i);
    expect(sql).not.toMatch(/delete from/i);
    expect(sql).not.toMatch(/truncate/i);
    expect(sql).toContain("drop constraint if exists crm_shipping_notices_manufacturer_check");
  });
});
