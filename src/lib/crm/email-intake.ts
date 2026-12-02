import { createHash, timingSafeEqual } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import type { SupabaseClient } from "@supabase/supabase-js";
import { orderCogsAlreadyApplied, orderCogsNaturalKey } from "@/lib/crm/order-cogs";
import { advanceJobStatus, jobStatusForQuote } from "@/lib/quote/lifecycle";
import { isLegacyQuoteId, isNewFormatQuoteId, normalizeQuoteId } from "@/lib/crm/quote-id";
import { extractJobNumbers, poOrSideMarkMatchesJob } from "@/lib/crm/po-side-mark";
import { crmJobStatuses, type CrmJobStatus, type CrmQuoteStatus } from "@/lib/crm/types";
import { CrmAuthError } from "@/lib/crm/auth";
import { IntakeError } from "@/lib/crm/email-intake/errors";
import { recordInstallationInvoice } from "@/lib/crm/email-intake/install-invoice";
import { recordPayment, voidPayment } from "@/lib/crm/email-intake/payment";
import { parseInstallInvoice, parsePayment, parsePaymentVoid } from "@/lib/crm/email-intake/schema";
import { getSupabaseServiceClient } from "@/lib/supabase-server";

export const EMAIL_INTAKE_TYPES = [
  "ORDER_CONFIRMED",
  "COST",
  "SHIPPED",
  "DELIVERED",
  "BACKORDER",
  "CONTRACT_COPY",
  "MEASURE_DOC",
  "CUSTOMER_EMAIL",
  "INSTALL_INVOICE",
  "PAYMENT",
  "PAYMENT_VOID",
] as const;

export type EmailIntakeType = (typeof EMAIL_INTAKE_TYPES)[number];

const MANUFACTURERS = ["Norman", "Onyx", "Lotus", "Sundance"] as const;
const SHIPPING_NOTICE_MANUFACTURERS = new Set(["Norman", "Onyx", "Lotus", "Sundance"]);
const ACTOR = "email-intake@805shutters.invalid";
const QUOTE_PIPELINE = ["draft", "sent", "approved", "sold", "ordered", "received", "installed", "invoiced", "paid"];
const TRACKING_PIPELINE = ["scheduled", "need_follow_up", "sold_need_deposit", "need_to_order", "ordered", "shipped", "balance_needed", "complete"];
const TERMINAL = new Set(["lost", "archived"]);
const OPEN_DRAFT = new Set(["needs_input", "queued", "processing", "review_ready", "order_confirmed"]);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export type PlannedWrite = {
  table: string;
  action: "update" | "insert";
  key: Record<string, string>;
  columns: Record<string, unknown>;
};

export type IntakeBookkeeping = {
  id: string;
  cogsAmount: number;
  manufacturerName: string | null;
  manufacturerOrderRef: string | null;
  meta: Record<string, unknown>;
};

export type IntakeVendorDraft = {
  id: string;
  manufacturer: string;
  manufacturerOrderRef: string | null;
  confirmedAt: string | null;
  status: string;
};

export type IntakeShippingNotice = {
  manufacturer: string;
  orderRef: string;
  poNumber: string | null;
  shipDate: string | null;
  carrier: string | null;
  tracking: string | null;
  eta: string | null;
  gmailMessageId: string | null;
};

export type IntakeOrderCogsEmail = {
  gmailMessageId: string;
  extractedOrderNumber: string | null;
  appliedAt: string | null;
  matchStatus: string;
  matchedQuoteId: string | null;
  matchedJobId: string | null;
};

export type IntakeJob = {
  quoteId: string;
  jobId: string;
  quoteNumber: string | null;
  sideMark: string | null;
  customerName: string;
  quoteTotal: number;
  soldAt: string | null;
  quoteStatus: string;
  jobStatus: string;
  orderedAt: string | null;
  receivedAt: string | null;
  manufacturerName: string | null;
  manufacturerOrderRef: string | null;
  materialsCost: number;
  quoteMeta: Record<string, unknown>;
  jobMeta: Record<string, unknown>;
  bookkeeping: IntakeBookkeeping | null;
  vendorDrafts: IntakeVendorDraft[];
  shippingNotices: IntakeShippingNotice[];
  orderCogsEmails: IntakeOrderCogsEmail[];
};

export type IntakeEvent = {
  messageId: string;
  httpStatus: number;
  result: Record<string, unknown>;
};

export type EmailIntakeStore = {
  findEvent(messageId: string): Promise<IntakeEvent | null>;
  insertEvent(row: {
    messageId: string;
    eventType: string;
    jobNumber: string | null;
    quoteId: string | null;
    jobId: string | null;
    manufacturer: string | null;
    orderRef: string | null;
    httpStatus: number;
    applied: boolean;
    result: Record<string, unknown>;
    payload: Record<string, unknown>;
  }): Promise<{ inserted: true } | { inserted: false; existing: IntakeEvent }>;
  findByJobNumber(jobNumber: string, orderRef?: string | null): Promise<IntakeJob[]>;
  findByQuoteId(quoteId: string, orderRef?: string | null): Promise<IntakeJob | null>;
  apply(writes: PlannedWrite[]): Promise<void>;
};

type Env = Record<string, string | undefined>;

export type EmailIntakeDeps = {
  now: () => Date;
  env: Env;
  store: EmailIntakeStore | null;
  /** Service-role client used by INSTALL_INVOICE, PAYMENT, and PAYMENT_VOID. Other types do not read it. */
  client?: SupabaseClient | null;
};

type IntakeDates = {
  ordered_at?: string;
  ship_date?: string;
  eta?: string;
  delivered_at?: string;
};

export type EmailIntakeInput = {
  messageId: string;
  type: EmailIntakeType;
  jobNumber: string | null;
  quoteId: string | null;
  manufacturer: string | null;
  orderRef: string | null;
  cogs: number | null;
  carrier: string | null;
  tracking: string | null;
  threadId: string | null;
  summary: string | null;
  dryRun: boolean;
  dates: IntakeDates;
  idempotencyKey: string | null;
  invoice: Record<string, unknown> | null;
  payment: Record<string, unknown> | null;
  paymentVoid: { paymentId: string; reason: string } | null;
};

type Outcome = {
  applied: boolean;
  reason: string | null;
  writes: PlannedWrite[];
  documents?: "logged_only";
};

export function quoteMatchesJobNumber(
  quote: { quoteNumber: string | null; sideMark: string | null },
  jobNumber: string,
) {
  if (quote.quoteNumber && poOrSideMarkMatchesJob(quote.quoteNumber, jobNumber)) return true;
  return poOrSideMarkMatchesJob(quote.sideMark, jobNumber);
}

export function bearerToken(header: string | null) {
  const match = /^Bearer\s+(\S+)\s*$/i.exec(header || "");
  return match?.[1] ?? null;
}

export function secretsMatch(provided: string, expected: string) {
  const actual = createHash("sha256").update(provided, "utf8").digest();
  const wanted = createHash("sha256").update(expected, "utf8").digest();
  return timingSafeEqual(actual, wanted);
}

function jsonError(status: number, error: string, extra: Record<string, unknown> = {}) {
  return NextResponse.json({ error, reason: extra.reason ?? error, ...extra }, { status });
}

function text(value: unknown, max: number) {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > max) return null;
  return trimmed;
}

function canonicalManufacturer(value: unknown) {
  if (typeof value !== "string") return null;
  const trimmed = value.trim().toLowerCase();
  return MANUFACTURERS.find((name) => name.toLowerCase() === trimmed) ?? null;
}

function validJobNumber(value: string) {
  return isNewFormatQuoteId(value) || isLegacyQuoteId(value);
}

function parseDate(value: string) {
  const day = /^(\d{4}-\d{2}-\d{2})(?:$|T)/.exec(value.trim());
  if (!day) return null;
  const [year, month, date] = day[1].split("-").map(Number);
  const utc = new Date(Date.UTC(year, month - 1, date));
  if (utc.getUTCFullYear() !== year || utc.getUTCMonth() !== month - 1 || utc.getUTCDate() !== date) return null;
  return day[1];
}

function parseTimestamp(value: string) {
  const parsed = Date.parse(value);
  if (!Number.isFinite(parsed)) return null;
  return new Date(parsed).toISOString();
}

export function parseEmailIntakeBody(body: unknown): { ok: true; value: EmailIntakeInput } | { ok: false; error: string; status?: number } {
  if (!body || typeof body !== "object" || Array.isArray(body)) return { ok: false, error: "A JSON object is required." };
  const record = body as Record<string, unknown>;
  const messageId = text(record.message_id, 200);
  if (!messageId) return { ok: false, error: "message_id is required." };
  if (typeof record.type !== "string" || !(EMAIL_INTAKE_TYPES as readonly string[]).includes(record.type)) {
    return { ok: false, error: `type must be one of ${EMAIL_INTAKE_TYPES.join(", ")}.` };
  }
  const type = record.type as EmailIntakeType;
  let jobNumber: string | null = null;
  if (record.job_number !== undefined && record.job_number !== null) {
    const raw = text(record.job_number, 200);
    const tokens = raw ? extractJobNumbers(raw) : [];
    if (tokens.length === 1) jobNumber = tokens[0];
    else if (raw && tokens.length === 0 && validJobNumber(normalizeQuoteId(raw))) jobNumber = normalizeQuoteId(raw);
    else {
      return { ok: false, error: "job_number must be an 805 job number such as 805-0172 or 805-A2K, or a PO that contains exactly one." };
    }
  }
  let quoteId: string | null = null;
  if (record.quote_id !== undefined && record.quote_id !== null) {
    const raw = text(record.quote_id, 80);
    if (!raw || !UUID.test(raw)) return { ok: false, error: "quote_id must be a UUID." };
    quoteId = raw.toLowerCase();
  }
  if (!jobNumber && !quoteId) return { ok: false, error: "job_number or quote_id is required." };
  let manufacturer: string | null = null;
  if (record.manufacturer !== undefined && record.manufacturer !== null && record.manufacturer !== "") {
    manufacturer = canonicalManufacturer(record.manufacturer);
    if (!manufacturer) return { ok: false, error: "manufacturer must be Norman, Onyx, Lotus, or Sundance." };
  }
  const orderRef = record.order_ref === undefined || record.order_ref === null || record.order_ref === ""
    ? null
    : text(record.order_ref, 150);
  if (record.order_ref !== undefined && record.order_ref !== null && record.order_ref !== "" && !orderRef) {
    return { ok: false, error: "order_ref must be text of 150 characters or less." };
  }
  let cogs: number | null = null;
  if (record.cogs !== undefined && record.cogs !== null) {
    if (typeof record.cogs !== "number" || !Number.isFinite(record.cogs) || record.cogs < 0 || record.cogs > 10_000_000) {
      return { ok: false, error: "cogs must be a non-negative amount." };
    }
    if (Math.abs(record.cogs * 100 - Math.round(record.cogs * 100)) > 0.0001) {
      return { ok: false, error: "cogs must be a non-negative amount." };
    }
    cogs = Math.round(record.cogs * 100) / 100;
  }
  const carrier = record.carrier === undefined || record.carrier === null || record.carrier === "" ? null : text(record.carrier, 120);
  if ((record.carrier ?? "") !== "" && record.carrier !== undefined && record.carrier !== null && !carrier) {
    return { ok: false, error: "carrier must be text of 120 characters or less." };
  }
  const tracking = record.tracking === undefined || record.tracking === null || record.tracking === "" ? null : text(record.tracking, 120);
  if ((record.tracking ?? "") !== "" && record.tracking !== undefined && record.tracking !== null && !tracking) {
    return { ok: false, error: "tracking must be text of 120 characters or less." };
  }
  const threadId = record.thread_id === undefined || record.thread_id === null || record.thread_id === "" ? null : text(record.thread_id, 200);
  if ((record.thread_id ?? "") !== "" && record.thread_id !== undefined && record.thread_id !== null && !threadId) {
    return { ok: false, error: "thread_id must be text of 200 characters or less." };
  }
  const summary = record.summary === undefined || record.summary === null || record.summary === "" ? null : text(record.summary, 4000);
  if ((record.summary ?? "") !== "" && record.summary !== undefined && record.summary !== null && !summary) {
    return { ok: false, error: "summary must be text of 4000 characters or less." };
  }
  if (record.dry_run !== undefined && typeof record.dry_run !== "boolean") {
    return { ok: false, error: "dry_run must be true or false." };
  }
  const dates: IntakeDates = {};
  if (record.dates !== undefined && record.dates !== null) {
    if (!record.dates || typeof record.dates !== "object" || Array.isArray(record.dates)) {
      return { ok: false, error: "dates must be an object." };
    }
    const bag = record.dates as Record<string, unknown>;
    for (const key of Object.keys(bag)) {
      if (!["ordered_at", "ship_date", "eta", "delivered_at"].includes(key)) {
        return { ok: false, error: "dates may include ordered_at, ship_date, eta, and delivered_at." };
      }
      if (typeof bag[key] !== "string" || !bag[key]) return { ok: false, error: `${key} must be a date.` };
      if (key === "ordered_at" || key === "delivered_at") {
        const stamp = parseTimestamp(bag[key] as string);
        if (!stamp) return { ok: false, error: `${key} must be a date.` };
        dates[key] = stamp;
      } else {
        const day = parseDate(bag[key] as string);
        if (!day) return { ok: false, error: `${key} must be a date.` };
        dates[key as "ship_date" | "eta"] = day;
      }
    }
  }
  if (type === "ORDER_CONFIRMED" || type === "COST" || type === "SHIPPED") {
    if (!manufacturer) return { ok: false, error: "manufacturer is required." };
    if (!orderRef) return { ok: false, error: "order_ref is required." };
  }
  if (type === "COST" && cogs === null) return { ok: false, error: "cogs is required." };
  if (type === "CUSTOMER_EMAIL") {
    if (!threadId) return { ok: false, error: "thread_id is required." };
    if (!summary) return { ok: false, error: "summary is required." };
  }
  const financial = type === "INSTALL_INVOICE" || type === "PAYMENT" || type === "PAYMENT_VOID";
  if (financial && !jobNumber && !quoteId) {
    return { ok: false, status: 422, error: "job_number or quote_id is required." };
  }
  let paymentVoid: { paymentId: string; reason: string } | null = null;
  if (type === "INSTALL_INVOICE" || type === "PAYMENT" || type === "PAYMENT_VOID") {
    try {
      if (type === "INSTALL_INVOICE") parseInstallInvoice(body);
      else if (type === "PAYMENT_VOID") {
        const parsed = parsePaymentVoid(body);
        paymentVoid = { paymentId: parsed.paymentId, reason: parsed.reason };
      } else parsePayment(body);
    } catch (error) {
      const message = error instanceof IntakeError ? error.message : "Email intake payload is invalid.";
      return { ok: false, status: 422, error: message };
    }
  }
  return {
    ok: true,
    value: {
      messageId,
      type,
      jobNumber,
      quoteId,
      manufacturer,
      orderRef,
      cogs,
      carrier,
      tracking,
      threadId,
      summary,
      dryRun: record.dry_run === true,
      dates,
      idempotencyKey: text(record.idempotency_key, 200),
      invoice: type === "INSTALL_INVOICE" && record.invoice && typeof record.invoice === "object" ? record.invoice as Record<string, unknown> : null,
      payment: type === "PAYMENT" && record.payment && typeof record.payment === "object" ? record.payment as Record<string, unknown> : null,
      paymentVoid,
    },
  };
}

function refTokens(value: string | null | undefined) {
  return (value || "").split(/[,\n]+/).map((token) => token.trim()).filter(Boolean);
}

function hasRef(value: string | null | undefined, ref: string) {
  return refTokens(value).some((token) => token.toLowerCase() === ref.toLowerCase());
}

function appendRef(current: string | null, ref: string) {
  if (hasRef(current, ref)) return current;
  if (!current?.trim()) return ref;
  return `${current.trim().replace(/,\s*$/, "")}, ${ref}`;
}

function sameManufacturer(current: string | null, next: string) {
  return !!current && current.trim().toLowerCase() === next.toLowerCase();
}

function roundMoney(value: number) {
  return Math.round((Number(value) || 0) * 100) / 100;
}

function rankAhead(current: string | null, target: string, tracking = false) {
  if (!current) return false;
  if (TERMINAL.has(current)) return true;
  const pipeline = tracking ? TRACKING_PIPELINE : QUOTE_PIPELINE;
  const from = pipeline.indexOf(current);
  const to = pipeline.indexOf(target);
  return from >= 0 && to >= 0 && from > to;
}

function forwardTracking(current: string | null, target: string) {
  if (current && TERMINAL.has(current)) return null;
  if (!current) return target;
  const from = TRACKING_PIPELINE.indexOf(current);
  const to = TRACKING_PIPELINE.indexOf(target);
  if (from < 0 || to < 0 || to <= from) return null;
  return target;
}

function nextStage(job: IntakeJob, target: string) {
  const current = visibleStage(job);
  const next = forwardTracking(current, target);
  if (!next) return null;
  if (!current && rankAhead(job.quoteStatus, target === "shipped" ? "received" : target)) return null;
  return next;
}

function trackingStage(meta: Record<string, unknown>) {
  const tracking = meta.job_tracking;
  if (!tracking || typeof tracking !== "object" || Array.isArray(tracking)) return null;
  const stage = (tracking as Record<string, unknown>).stage;
  return typeof stage === "string" ? stage : null;
}

function withStage(meta: Record<string, unknown>, stage: string, now: string) {
  const current = meta.job_tracking && typeof meta.job_tracking === "object" && !Array.isArray(meta.job_tracking)
    ? meta.job_tracking as Record<string, unknown>
    : {};
  return {
    ...meta,
    job_tracking: {
      ...current,
      stage,
      updated_at: now,
      updated_by: ACTOR,
      source: "email-intake",
    },
  };
}

function nextJobStatus(current: string, quoteStatus: CrmQuoteStatus) {
  if (!(crmJobStatuses as readonly string[]).includes(current)) return null;
  const next = advanceJobStatus(current as CrmJobStatus, jobStatusForQuote(quoteStatus));
  return next === current ? null : next;
}

function objectMeta(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function stringList(value: unknown) {
  if (Array.isArray(value)) return value.map((item) => String(item || "").trim()).filter(Boolean);
  if (typeof value === "string" && value.trim()) return [value.trim()];
  return [];
}

function costKeyRecorded(meta: Record<string, unknown>, manufacturer: string, orderRef: string, messageId: string) {
  return orderCogsAlreadyApplied({
    meta,
    manufacturerName: "not-the-column",
    manufacturerOrderRef: null,
    cogsAmount: 0,
    manufacturer,
    orderNumber: orderRef,
    messageId,
  });
}

function withOrderCogsMeta(
  meta: Record<string, unknown>,
  input: { manufacturer: string; orderRef: string; messageId: string; amount: number; previous: number; next: number; now: string },
) {
  const key = orderCogsNaturalKey(input.manufacturer, input.orderRef);
  const applications = Array.isArray(meta.orderCogsApplications) ? meta.orderCogsApplications : [];
  return {
    ...meta,
    orderCogsSource: typeof meta.orderCogsSource === "string" ? meta.orderCogsSource : "email-intake",
    orderCogsMessageIds: [...new Set([...stringList(meta.orderCogsMessageIds), input.messageId])],
    orderCogsOrderRefs: [...new Set([...stringList(meta.orderCogsOrderRefs), input.orderRef])],
    orderCogsOrderKeys: [...new Set([...stringList(meta.orderCogsOrderKeys).map((item) => item.toLowerCase()), key].filter(Boolean))],
    orderCogsAppliedAt: input.now,
    orderCogsAddedAmount: input.amount,
    orderCogsPreviousAmount: input.previous,
    orderCogsTotalAmount: input.next,
    orderCogsApplications: [...applications, {
      gmailMessageId: input.messageId,
      manufacturer: input.manufacturer,
      orderNumber: input.orderRef,
      orderAmount: input.amount,
      previousCogsAmount: input.previous,
      nextCogsAmount: input.next,
      appliedAt: input.now,
      source: "email-intake",
    }].slice(-20),
  };
}

function cronManufacturerName(current: string | null, next: string) {
  if (!current?.trim()) return next;
  if (current.trim().toLowerCase() === next.toLowerCase() || current === "Other") return current;
  return "Other";
}

function visibleStage(job: IntakeJob) {
  const jobStage = trackingStage(job.jobMeta);
  const quoteStage = trackingStage(job.quoteMeta);
  if (!jobStage) return quoteStage;
  if (!quoteStage) return jobStage;
  if (rankAhead(jobStage, quoteStage, true)) return jobStage;
  if (rankAhead(quoteStage, jobStage, true)) return quoteStage;
  return jobStage;
}

function pushJobUpdate(writes: PlannedWrite[], job: IntakeJob, patch: { status?: string | null; stage?: string | null }, now: string) {
  const columns: Record<string, unknown> = {};
  if (patch.status) columns.status = patch.status;
  if (patch.stage) columns.meta = withStage(job.jobMeta, patch.stage, now);
  if (!Object.keys(columns).length) return;
  writes.push({ table: "crm_jobs", action: "update", key: { id: job.jobId }, columns });
}

function planOrderConfirmed(job: IntakeJob, input: EmailIntakeInput, now: string): Outcome {
  const manufacturer = input.manufacturer as string;
  const orderRef = input.orderRef as string;
  const draftHit = job.vendorDrafts.some((draft) => sameManufacturer(draft.manufacturer, manufacturer) && hasRef(draft.manufacturerOrderRef, orderRef));
  if (hasRef(job.manufacturerOrderRef, orderRef) || (job.bookkeeping && hasRef(job.bookkeeping.manufacturerOrderRef, orderRef)) || draftHit) {
    return { applied: false, reason: "Manufacturer order number is already recorded.", writes: [] };
  }
  const writes: PlannedWrite[] = [];
  const reasons: string[] = [];
  const orderedAt = input.dates.ordered_at || now;
  const stage = nextStage(job, "ordered");
  if (stage) pushJobUpdate(writes, job, { status: nextJobStatus(job.jobStatus, "ordered"), stage }, now);
  else {
    pushJobUpdate(writes, job, { status: nextJobStatus(job.jobStatus, "ordered") }, now);
    if (rankAhead(visibleStage(job), "ordered", true)) reasons.push(`Job tracking stage ${visibleStage(job)} was not moved backward to ordered.`);
  }
  if (job.bookkeeping && (!job.bookkeeping.manufacturerName || sameManufacturer(job.bookkeeping.manufacturerName, manufacturer))) {
    const columns: Record<string, unknown> = {};
    if (!job.bookkeeping.manufacturerName) columns.manufacturer_name = manufacturer;
    const nextRef = appendRef(job.bookkeeping.manufacturerOrderRef, orderRef);
    if (nextRef !== job.bookkeeping.manufacturerOrderRef) columns.manufacturer_order_ref = nextRef;
    if (Object.keys(columns).length) {
      writes.push({ table: "crm_quote_bookkeeping_entries", action: "update", key: { id: job.bookkeeping.id }, columns });
    }
  }
  const drafts = job.vendorDrafts.filter((draft) => sameManufacturer(draft.manufacturer, manufacturer) && OPEN_DRAFT.has(draft.status));
  for (const draft of drafts) {
    if (draft.manufacturerOrderRef && !hasRef(draft.manufacturerOrderRef, orderRef)) continue;
    const columns: Record<string, unknown> = {};
    if (!draft.manufacturerOrderRef) columns.manufacturer_order_ref = orderRef;
    if (!draft.confirmedAt) columns.confirmed_at = orderedAt;
    if (draft.status !== "order_confirmed") columns.status = "order_confirmed";
    if (Object.keys(columns).length) {
      writes.push({ table: "crm_vendor_order_drafts", action: "update", key: { id: draft.id }, columns });
    }
  }
  if (!writes.length) {
    return { applied: false, reason: reasons.join(" ") || "Order confirmation is already recorded.", writes: [] };
  }
  return { applied: true, reason: reasons.join(" ") || null, writes };
}

function planCost(job: IntakeJob, input: EmailIntakeInput, now: string): Outcome {
  const manufacturer = input.manufacturer as string;
  const orderRef = input.orderRef as string;
  const amount = input.cogs as number;
  const keyed = costKeyRecorded(job.quoteMeta, manufacturer, orderRef, input.messageId)
    || (job.bookkeeping ? costKeyRecorded(job.bookkeeping.meta, manufacturer, orderRef, input.messageId) : false);
  const emailed = job.orderCogsEmails.some((email) =>
    Boolean(email.appliedAt)
    && email.extractedOrderNumber?.trim().toLowerCase() === orderRef.toLowerCase()
    && (email.matchedQuoteId === job.quoteId || email.matchedJobId === job.jobId));
  if (keyed || emailed) {
    return { applied: false, reason: "This manufacturer order cost is already recorded.", writes: [] };
  }
  const writes: PlannedWrite[] = [];
  const previous = job.bookkeeping ? roundMoney(job.bookkeeping.cogsAmount) : 0;
  const next = roundMoney(previous + amount);
  const metaInput = { manufacturer, orderRef, messageId: input.messageId, amount, previous, next, now };
  const name = cronManufacturerName(job.bookkeeping?.manufacturerName ?? null, manufacturer);
  const nextRef = appendRef(job.bookkeeping?.manufacturerOrderRef ?? null, orderRef);
  if (job.bookkeeping) {
    writes.push({
      table: "crm_quote_bookkeeping_entries",
      action: "update",
      key: { id: job.bookkeeping.id },
      columns: {
        cogs_amount: next,
        manufacturer_name: name,
        ...(nextRef ? { manufacturer_order_ref: nextRef } : {}),
        meta: withOrderCogsMeta(job.bookkeeping.meta, metaInput),
      },
    });
  } else {
    writes.push({
      table: "crm_quote_bookkeeping_entries",
      action: "insert",
      key: { quote_id: job.quoteId },
      columns: {
        quote_id: job.quoteId,
        job_id: job.jobId,
        source: "crm_quote",
        customer_name: job.customerName || "Customer",
        sold_date: job.soldAt ? job.soldAt.slice(0, 10) : null,
        total_amount: roundMoney(job.quoteTotal),
        cogs_amount: next,
        manufacturer_name: name,
        manufacturer_order_ref: nextRef,
        meta: withOrderCogsMeta({}, metaInput),
      },
    });
  }
  const existingEmail = job.orderCogsEmails.find((email) => email.gmailMessageId === input.messageId);
  const emailColumns = {
    mailbox_email: ACTOR,
    gmail_message_id: input.messageId,
    extracted_order_number: orderRef,
    extracted_order_amount: amount,
    matched_job_id: job.jobId,
    matched_quote_id: job.quoteId,
    matched_bookkeeping_entry_id: job.bookkeeping?.id ?? null,
    match_status: "matched",
    match_reason: "Email intake COST.",
    processed_at: now,
    applied_at: now,
    raw: { source: "email-intake", manufacturer, order_key: orderCogsNaturalKey(manufacturer, orderRef) },
  };
  writes.push({
    table: "crm_order_cogs_emails",
    action: existingEmail ? "update" : "insert",
    key: existingEmail ? { gmail_message_id: input.messageId } : { gmail_message_id: input.messageId },
    columns: emailColumns,
  });
  return { applied: true, reason: null, writes };
}

function shippingColumns(job: IntakeJob, input: EmailIntakeInput) {
  const current = job.shippingNotices.find((notice) =>
    sameManufacturer(notice.manufacturer, input.manufacturer || "") && notice.orderRef.toLowerCase() === (input.orderRef || "").toLowerCase());
  const fill: Record<string, unknown> = {};
  if (input.carrier && !current?.carrier) fill.carrier = input.carrier;
  if (input.tracking && !current?.tracking) fill.tracking = input.tracking;
  if (input.dates.ship_date && !current?.shipDate) fill.ship_date = input.dates.ship_date;
  if (input.dates.eta && !current?.eta) fill.eta = input.dates.eta;
  const poNumber = input.jobNumber || job.quoteNumber;
  if (poNumber && !current?.poNumber) fill.po_number = poNumber;
  if (!current?.gmailMessageId) fill.gmail_message_id = input.messageId;
  return { current, fill };
}

function planShipped(job: IntakeJob, input: EmailIntakeInput, now: string): Outcome {
  const manufacturer = input.manufacturer as string;
  const orderRef = input.orderRef as string;
  const writes: PlannedWrite[] = [];
  const reasons: string[] = [];
  if (!SHIPPING_NOTICE_MANUFACTURERS.has(manufacturer)) {
    reasons.push(`${manufacturer} is not stored on crm_shipping_notices.`);
  } else {
    const { current, fill } = shippingColumns(job, input);
    if (!current) {
      writes.push({
        table: "crm_shipping_notices",
        action: "insert",
        key: { manufacturer, order_ref: orderRef },
        columns: {
          manufacturer,
          order_ref: orderRef,
          ship_date_source: "notice",
          ...fill,
        },
      });
    } else if (Object.keys(fill).length) {
      writes.push({
        table: "crm_shipping_notices",
        action: "update",
        key: { manufacturer: current.manufacturer, order_ref: current.orderRef },
        columns: fill,
      });
    }
  }
  const stage = nextStage(job, "shipped");
  if (stage) pushJobUpdate(writes, job, { stage }, now);
  else if (rankAhead(visibleStage(job), "shipped", true)) {
    reasons.push(`Job tracking stage ${visibleStage(job)} was not moved backward to shipped.`);
  }
  if (!writes.length) {
    return { applied: false, reason: reasons.join(" ") || "Shipping notice is already recorded.", writes: [] };
  }
  return { applied: true, reason: reasons.join(" ") || null, writes };
}

function planDelivered(job: IntakeJob, input: EmailIntakeInput, now: string): Outcome {
  const writes: PlannedWrite[] = [];
  const reasons: string[] = [];
  const stage = nextStage(job, "shipped");
  const jobStatus = nextJobStatus(job.jobStatus, "received");
  if (stage || jobStatus) pushJobUpdate(writes, job, { status: jobStatus, stage }, now);
  else if (rankAhead(visibleStage(job), "shipped", true) || rankAhead(job.quoteStatus, "received")) {
    reasons.push("Job status was not moved backward.");
  }
  if (input.manufacturer && input.orderRef && SHIPPING_NOTICE_MANUFACTURERS.has(input.manufacturer)) {
    const shipped = planShipped(job, input, now);
    for (const write of shipped.writes) {
      if (write.table === "crm_shipping_notices") writes.push(write);
    }
  }
  if (!writes.length) return { applied: false, reason: reasons.join(" ") || "Delivery is already recorded.", writes: [] };
  return { applied: true, reason: reasons.filter(Boolean).join(" ") || null, writes };
}

function planCustomerEmail(job: IntakeJob, input: EmailIntakeInput): Outcome {
  return {
    applied: true,
    reason: null,
    writes: [{
      table: "crm_activity_events",
      action: "insert",
      key: { entity_id: job.jobId, action: "email_intake.customer_email" },
      columns: {
        actor_email: ACTOR,
        entity_type: "job",
        entity_id: job.jobId,
        action: "email_intake.customer_email",
        metadata: { message_id: input.messageId, thread_id: input.threadId, summary: input.summary },
        after_data: { message_id: input.messageId, thread_id: input.threadId, summary: input.summary },
      },
    }],
  };
}

export function planEmailIntake(job: IntakeJob, input: EmailIntakeInput, now: string): Outcome {
  if (input.type === "ORDER_CONFIRMED") return planOrderConfirmed(job, input, now);
  if (input.type === "COST") return planCost(job, input, now);
  if (input.type === "SHIPPED") return planShipped(job, input, now);
  if (input.type === "DELIVERED") return planDelivered(job, input, now);
  if (input.type === "BACKORDER") {
    return { applied: true, reason: "Backorder logged on the job. Status was not changed.", writes: [] };
  }
  if (input.type === "CONTRACT_COPY" || input.type === "MEASURE_DOC") {
    return {
      applied: true,
      reason: "Logged and linked to the job. No inbound document file was included, and there is no document table for a contract or measure copy without a file.",
      writes: [],
      documents: "logged_only",
    };
  }
  return planCustomerEmail(job, input);
}

function resultBody(job: IntakeJob, input: EmailIntakeInput, outcome: Outcome, dryRun: boolean) {
  return {
    applied: dryRun ? false : outcome.applied,
    ...(dryRun ? { dry_run: true, would_apply: outcome.applied } : {}),
    type: input.type,
    message_id: input.messageId,
    quote_id: job.quoteId,
    job_id: job.jobId,
    job_number: job.quoteNumber ?? input.jobNumber,
    manufacturer: input.manufacturer,
    order_ref: input.orderRef,
    reason: outcome.reason,
    writes: outcome.writes,
    ...(outcome.documents ? { documents: outcome.documents } : {}),
  };
}

async function remember(
  store: EmailIntakeStore,
  input: EmailIntakeInput,
  job: IntakeJob | null,
  httpStatus: number,
  applied: boolean,
  result: Record<string, unknown>,
) {
  const saved = await store.insertEvent({
    messageId: input.messageId,
    eventType: input.type,
    jobNumber: job?.quoteNumber ?? input.jobNumber,
    quoteId: job?.quoteId ?? input.quoteId,
    jobId: job?.jobId ?? null,
    manufacturer: input.manufacturer,
    orderRef: input.orderRef,
    httpStatus,
    applied,
    result,
    payload: {
      type: input.type,
      job_number: input.jobNumber,
      quote_id: input.quoteId,
      manufacturer: input.manufacturer,
      order_ref: input.orderRef,
      cogs: input.cogs,
      carrier: input.carrier,
      tracking: input.tracking,
      thread_id: input.threadId,
      dates: input.dates,
      dry_run: input.dryRun,
      idempotency_key: input.idempotencyKey,
      invoice: input.invoice,
      payment: input.payment,
    },
  });
  return saved;
}

export function defaultEmailIntakeDeps(): EmailIntakeDeps {
  const client = getSupabaseServiceClient();
  return {
    now: () => new Date(),
    env: process.env,
    store: createSupabaseEmailIntakeStore(client),
    client,
  };
}

async function finishFinancialIntake(
  deps: EmailIntakeDeps,
  store: EmailIntakeStore,
  input: EmailIntakeInput,
  job: IntakeJob,
  payload: unknown,
) {
  if (!deps.client) return jsonError(503, "Email intake log is unavailable.");
  const target = {
    quoteId: job.quoteId,
    jobId: job.jobId,
    quoteNumber: job.quoteNumber,
    quoteStatus: job.quoteStatus,
    customerName: job.customerName,
    quoteTotal: job.quoteTotal,
    materialsCost: job.materialsCost,
    soldAt: job.soldAt,
  };
  try {
    const recorded = input.type === "INSTALL_INVOICE"
      ? await recordInstallationInvoice(deps.client, payload, target)
      : input.type === "PAYMENT_VOID"
        ? await voidPayment(deps.client, payload, target)
        : await recordPayment(deps.client, payload, target);
    const body = {
      ...recorded,
      message_id: input.messageId,
      applied: input.dryRun ? false : !recorded.reused,
    };
    if (input.dryRun) return NextResponse.json(body);
    try {
      const saved = await remember(store, input, job, 200, body.applied, body);
      if (!saved.inserted) return NextResponse.json(saved.existing.result, { status: 409 });
    } catch (error) {
      console.warn("[email-intake] log insert failed", error instanceof Error ? error.name : "Error");
      return jsonError(503, "Email intake log is unavailable.");
    }
    return NextResponse.json(body);
  } catch (error) {
    const status = error instanceof IntakeError
      ? error.status
      : error instanceof CrmAuthError
        ? (error.status === 400 ? 422 : error.status)
        : 503;
    if (status !== 409 && status !== 422) {
      console.warn("[email-intake] write failed", error instanceof Error ? error.name : "Error");
      return jsonError(503, "Email intake could not be saved.");
    }
    const message = error instanceof Error && error.message ? error.message : "Email intake failed.";
    const body = { error: message, reason: message };
    if (!input.dryRun) {
      try {
        const saved = await remember(store, input, job, status, false, body);
        if (!saved.inserted) return NextResponse.json(saved.existing.result, { status: 409 });
      } catch (logError) {
        console.warn("[email-intake] log insert failed", logError instanceof Error ? logError.name : "Error");
        return jsonError(503, "Email intake log is unavailable.");
      }
    }
    return NextResponse.json(body, { status });
  }
}

export async function handleEmailIntake(request: NextRequest, deps: EmailIntakeDeps = defaultEmailIntakeDeps()) {
  const expected = deps.env.EMAIL_INTAKE_BOT_TOKEN?.trim() || "";
  if (!expected) return jsonError(503, "Email intake token is not configured.");
  const provided = bearerToken(request.headers.get("authorization"));
  if (!provided || !secretsMatch(provided, expected)) return jsonError(401, "Unauthorized");
  let payload: unknown;
  try {
    payload = await request.json();
  } catch {
    return jsonError(400, "A JSON object is required.");
  }
  const parsed = parseEmailIntakeBody(payload);
  const rawType = payload && typeof payload === "object" && !Array.isArray(payload) ? (payload as { type?: unknown }).type : null;
  const financialRequest = rawType === "INSTALL_INVOICE" || rawType === "PAYMENT" || rawType === "PAYMENT_VOID";
  if (!parsed.ok) return jsonError(parsed.status ?? (financialRequest ? 422 : 400), parsed.error);
  const input = parsed.value;
  if (!deps.store) return jsonError(503, "Email intake log is unavailable.");
  const store = deps.store;
  let existing: IntakeEvent | null;
  try {
    existing = await store.findEvent(input.messageId);
  } catch (error) {
    console.warn("[email-intake] log lookup failed", error instanceof Error ? error.name : "Error");
    return jsonError(503, "Email intake log is unavailable.");
  }
  if (existing) return NextResponse.json(existing.result, { status: 409 });

  let job: IntakeJob | null = null;
  let matchStatus = 200;
  let matchBody: Record<string, unknown> | null = null;
  try {
    const byNumber = input.jobNumber ? await store.findByJobNumber(input.jobNumber, input.orderRef) : [];
    const byId = input.quoteId ? await store.findByQuoteId(input.quoteId, input.orderRef) : null;
    if (input.jobNumber && byNumber.length > 1) {
      matchStatus = 409;
      matchBody = { error: "job_number matches more than one job.", reason: "job_number matches more than one job." };
    } else if (input.jobNumber && input.quoteId) {
      const numbered = byNumber[0] ?? null;
      if (!numbered && !byId) {
        matchStatus = 422;
        matchBody = { error: "No job matches that 805 job number or quote id.", reason: "No job matches that 805 job number or quote id." };
      } else if (!numbered || !byId || numbered.quoteId !== byId.quoteId) {
        matchStatus = 409;
        matchBody = { error: "job_number and quote_id do not refer to the same job.", reason: "job_number and quote_id do not refer to the same job." };
      } else job = numbered;
    } else if (input.jobNumber) {
      if (!byNumber.length) {
        matchStatus = 422;
        matchBody = { error: "No job matches that 805 job number.", reason: "No job matches that 805 job number." };
      } else job = byNumber[0];
    } else if (!byId) {
      matchStatus = 422;
      matchBody = { error: "No job matches that quote id.", reason: "No job matches that quote id." };
    } else job = byId;
  } catch (error) {
    console.warn("[email-intake] match failed", error instanceof Error ? error.name : "Error");
    return jsonError(503, "Email intake log is unavailable.");
  }
  if (!job || matchBody) {
    if (!input.dryRun && matchBody) {
      try {
        const saved = await remember(store, input, null, matchStatus, false, matchBody);
        if (!saved.inserted) return NextResponse.json(saved.existing.result, { status: 409 });
      } catch (error) {
        console.warn("[email-intake] log insert failed", error instanceof Error ? error.name : "Error");
        return jsonError(503, "Email intake log is unavailable.");
      }
    }
    return NextResponse.json(matchBody, { status: matchStatus });
  }

  if (input.type === "INSTALL_INVOICE" || input.type === "PAYMENT" || input.type === "PAYMENT_VOID") {
    return finishFinancialIntake(deps, store, input, job, payload);
  }

  const outcome = planEmailIntake(job, input, deps.now().toISOString());
  const body = resultBody(job, input, outcome, input.dryRun);
  if (input.dryRun) return NextResponse.json(body);
  try {
    if (outcome.writes.length) await store.apply(outcome.writes);
  } catch (error) {
    console.warn("[email-intake] write failed", error instanceof Error ? error.name : "Error");
    return jsonError(503, "Email intake could not be saved.");
  }
  try {
    const saved = await remember(store, input, job, 200, outcome.applied, body);
    if (!saved.inserted) return NextResponse.json(saved.existing.result, { status: 409 });
  } catch (error) {
    console.warn("[email-intake] log insert failed", error instanceof Error ? error.name : "Error");
    return jsonError(503, "Email intake log is unavailable.");
  }
  return NextResponse.json(body);
}

const QUOTE_COLUMNS = "id,job_id,quote_number,side_mark,customer_name,quote_total,sold_at,status,ordered_at,received_at,manufacturer_name,manufacturer_order_ref,materials_cost,meta";

function asRecord(value: unknown) {
  return value && typeof value === "object" ? value as Record<string, unknown> : null;
}

function textOrNull(value: unknown) {
  return typeof value === "string" && value.trim() ? value : null;
}

export function createSupabaseEmailIntakeStore(client: SupabaseClient | null): EmailIntakeStore | null {
  if (!client) return null;
  async function hydrate(row: Record<string, unknown>, orderRef: string | null): Promise<IntakeJob | null> {
    const quoteId = String(row.id);
    const jobId = String(row.job_id);
    const [jobResult, entryResult, draftResult, noticeResult, emailResult] = await Promise.all([
      client!.from("crm_jobs").select("id,status,customer_name,meta").eq("id", jobId).maybeSingle(),
      client!.from("crm_quote_bookkeeping_entries").select("id,cogs_amount,manufacturer_name,manufacturer_order_ref,meta").eq("quote_id", quoteId).maybeSingle(),
      client!.from("crm_vendor_order_drafts").select("id,manufacturer,manufacturer_order_ref,confirmed_at,status").eq("crm_quote_id", quoteId).is("superseded_at", null),
      orderRef
        ? client!.from("crm_shipping_notices").select("manufacturer,order_ref,po_number,ship_date,carrier,tracking,eta,gmail_message_id").ilike("order_ref", orderRef)
        : Promise.resolve({ data: [], error: null }),
      orderRef
        ? client!.from("crm_order_cogs_emails").select("gmail_message_id,extracted_order_number,applied_at,match_status,matched_quote_id,matched_job_id").ilike("extracted_order_number", orderRef).limit(20)
        : Promise.resolve({ data: [], error: null }),
    ]);
    if (jobResult.error || entryResult.error || draftResult.error || noticeResult.error || emailResult.error) {
      throw new Error("Email intake match is unavailable.");
    }
    const job = asRecord(jobResult.data);
    const entry = asRecord(entryResult.data);
    return {
      quoteId,
      jobId,
      quoteNumber: textOrNull(row.quote_number),
      sideMark: textOrNull(row.side_mark),
      customerName: textOrNull(row.customer_name) || textOrNull(job?.customer_name) || "Customer",
      quoteTotal: Number(row.quote_total) || 0,
      soldAt: textOrNull(row.sold_at),
      quoteStatus: String(row.status || ""),
      jobStatus: String(job?.status || ""),
      orderedAt: textOrNull(row.ordered_at),
      receivedAt: textOrNull(row.received_at),
      manufacturerName: textOrNull(row.manufacturer_name),
      manufacturerOrderRef: textOrNull(row.manufacturer_order_ref),
      materialsCost: Number(row.materials_cost) || 0,
      quoteMeta: objectMeta(row.meta),
      jobMeta: objectMeta(job?.meta),
      bookkeeping: entry ? {
        id: String(entry.id),
        cogsAmount: Number(entry.cogs_amount) || 0,
        manufacturerName: textOrNull(entry.manufacturer_name),
        manufacturerOrderRef: textOrNull(entry.manufacturer_order_ref),
        meta: objectMeta(entry.meta),
      } : null,
      vendorDrafts: (Array.isArray(draftResult.data) ? draftResult.data : []).map((item) => {
        const draft = asRecord(item) || {};
        return {
          id: String(draft.id),
          manufacturer: String(draft.manufacturer || ""),
          manufacturerOrderRef: textOrNull(draft.manufacturer_order_ref),
          confirmedAt: textOrNull(draft.confirmed_at),
          status: String(draft.status || ""),
        };
      }),
      shippingNotices: (Array.isArray(noticeResult.data) ? noticeResult.data : []).map((item) => {
        const notice = asRecord(item) || {};
        return {
          manufacturer: String(notice.manufacturer || ""),
          orderRef: String(notice.order_ref || ""),
          poNumber: textOrNull(notice.po_number),
          shipDate: textOrNull(notice.ship_date),
          carrier: textOrNull(notice.carrier),
          tracking: textOrNull(notice.tracking),
          eta: textOrNull(notice.eta),
          gmailMessageId: textOrNull(notice.gmail_message_id),
        };
      }),
      orderCogsEmails: (Array.isArray(emailResult.data) ? emailResult.data : []).map((item) => {
        const email = asRecord(item) || {};
        return {
          gmailMessageId: String(email.gmail_message_id || ""),
          extractedOrderNumber: textOrNull(email.extracted_order_number),
          appliedAt: textOrNull(email.applied_at),
          matchStatus: String(email.match_status || ""),
          matchedQuoteId: textOrNull(email.matched_quote_id),
          matchedJobId: textOrNull(email.matched_job_id),
        };
      }),
    };
  }

  return {
    async findEvent(messageId) {
      const { data, error } = await client.from("crm_email_intake_events").select("message_id,http_status,result").eq("message_id", messageId).maybeSingle();
      if (error) throw new Error(error.code || "log");
      const row = asRecord(data);
      if (!row) return null;
      return { messageId: String(row.message_id), httpStatus: Number(row.http_status), result: objectMeta(row.result) };
    },
    async insertEvent(row) {
      const { error } = await client.from("crm_email_intake_events").insert({
        message_id: row.messageId,
        event_type: row.eventType,
        job_number: row.jobNumber,
        quote_id: row.quoteId,
        job_id: row.jobId,
        manufacturer: row.manufacturer,
        order_ref: row.orderRef,
        http_status: row.httpStatus,
        applied: row.applied,
        result: row.result,
        payload: row.payload,
      });
      if (error?.code === "23505") {
        const existing = await this.findEvent(row.messageId);
        if (!existing) throw new Error("duplicate");
        return { inserted: false, existing };
      }
      if (error) throw new Error(error.code || "log");
      return { inserted: true };
    },
    async findByJobNumber(jobNumber, orderRef) {
      const { data, error } = await client.from("crm_quotes").select(QUOTE_COLUMNS).or(`quote_number.ilike.${jobNumber},side_mark.ilike.%${jobNumber}`);
      if (error) throw new Error(error.code || "match");
      const rows = (Array.isArray(data) ? data : []).map((item) => asRecord(item)).filter((item): item is Record<string, unknown> => Boolean(item));
      const matches = rows.filter((row) => quoteMatchesJobNumber({
        quoteNumber: textOrNull(row.quote_number),
        sideMark: textOrNull(row.side_mark),
      }, jobNumber));
      const jobs = await Promise.all(matches.map((row) => hydrate(row, orderRef ?? null)));
      return jobs.filter((job): job is IntakeJob => Boolean(job));
    },
    async findByQuoteId(quoteId, orderRef) {
      const { data, error } = await client.from("crm_quotes").select(QUOTE_COLUMNS).eq("id", quoteId).maybeSingle();
      if (error) throw new Error(error.code || "match");
      const row = asRecord(data);
      if (!row) return null;
      return hydrate(row, orderRef ?? null);
    },
    async apply(writes) {
      for (const write of writes) {
        const query = write.action === "insert"
          ? client.from(write.table).insert(write.columns)
          : Object.entries(write.key).reduce((filter, [column, value]) => filter.eq(column, value), client.from(write.table).update(write.columns));
        const { error } = await query;
        if (error) {
          console.warn("[email-intake] write failed", { table: write.table, code: error.code || "error" });
          throw new Error("Email intake could not be saved.");
        }
      }
    },
  };
}
