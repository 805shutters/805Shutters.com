import { toE164 } from "@/lib/notify/phone";

/**
 * Staff text policy for 805 quote and post-sale reminders.
 *
 * Texts stay off unless STAFF_TEXT_ALERTS_ENABLED is the exact string "true".
 * One run cannot send more than STAFF_TEXT_ALERTS_MAX_PER_RUN Twilio messages
 * (default 3). Items whose clock started before go-live are not texted one by
 * one; they roll into a single digest. Dedupe is permanent.
 */

export const STAFF_TEXT_ALERTS_ENABLED_ENV = "STAFF_TEXT_ALERTS_ENABLED";
export const STAFF_TEXT_ALERTS_MAX_PER_RUN_ENV = "STAFF_TEXT_ALERTS_MAX_PER_RUN";
export const STAFF_TEXT_ALERTS_GOLIVE_AT_ENV = "STAFF_TEXT_ALERTS_GOLIVE_AT";

/** 6:00 PM America/Los_Angeles on 2026-11-28, the escalations cron's first run. */
export const DEFAULT_STAFF_TEXT_GOLIVE_AT = "2026-11-29T02:00:00.000Z";
export const DEFAULT_STAFF_TEXT_CAP = 3;
export const STAFF_TEXT_CAP_LIMIT = 20;
export const STAFF_TEXT_POLICY_VERSION = "staff-text-v2";
export const STAFF_DIGEST_EVENT = "staff_alert_digest";

export const PRE_SALE_EVENT = "quote_not_sent_24h";
export const ORDER_EVENT = "order_not_entered_24h";
export const DEPOSIT_EVENT = "deposit_missing_24h";
export const SHIPPING_EVENT = "shipping_unconfirmed_24h";

export const MANAGED_STAFF_TEXT_EVENTS = [
  PRE_SALE_EVENT,
  ORDER_EVENT,
  DEPOSIT_EVENT,
  SHIPPING_EVENT,
  STAFF_DIGEST_EVENT,
] as const;

export type ManagedStaffTextEvent = (typeof MANAGED_STAFF_TEXT_EVENTS)[number];

const SMS_CHANNELS = new Set(["sms", "text", "phone"]);
const EMAIL_CHANNELS = new Set(["email"]);
const SOLD_STATUSES = new Set(["sold", "approved", "ordered", "received", "installed", "invoiced", "paid"]);
const ORDERED_STATUSES = new Set(["ordered", "received", "installed", "invoiced", "paid"]);

export type SourceAvailability = "wired" | "stub";
export type SourceResult = "found" | "missing" | "error" | "unreachable";

export type StageSource = {
  id: string;
  availability: SourceAvailability;
  /** Where this check reads. */
  reads: string;
};

export type StaffTextStage = {
  stage: string;
  eventType: string;
  kind: "pre-sale" | "post-sale";
  trigger: string;
  sources: readonly StageSource[];
  clearsWhen: string;
};

export const STAFF_TEXT_STAGES: readonly StaffTextStage[] = [
  {
    stage: "quote_not_sent",
    eventType: PRE_SALE_EVENT,
    kind: "pre-sale",
    trigger: "A pre-sale job is at least 24 hours old and this customer has never been sent a quote.",
    sources: [
      {
        id: "crm_quote_send",
        availability: "wired",
        reads: "crm_quotes.sent_at, crm_quotes.sent_via, and status sent",
      },
      {
        id: "native_delivery_attempts",
        availability: "wired",
        reads: "sales_quote_v2_delivery_attempts in state sent on the email or sms channel",
      },
    ],
    clearsWhen: "Any quote matched to this customer was sent by phone/SMS or by email. The reminder stays off for that customer.",
  },
  {
    stage: "deposit_missing",
    eventType: DEPOSIT_EVENT,
    kind: "post-sale",
    trigger: "A sold contract is at least 24 hours old and still requires a deposit.",
    sources: [
      {
        id: "job_deposit_paid",
        availability: "wired",
        reads: "crm_jobs.deposit_paid",
      },
      {
        id: "ledger_payments",
        availability: "wired",
        reads: "crm_quote_bookkeeping_payments (check, cash, Zelle, Venmo, and card receipts posted to the ledger)",
      },
    ],
    clearsWhen: "The job shows a deposit, or the ledger has a payment with an amount for that job or quote.",
  },
  {
    stage: "order_not_entered",
    eventType: ORDER_EVENT,
    kind: "post-sale",
    trigger: "A sold contract is at least 24 hours old and has no manufacturer order on file.",
    sources: [
      {
        id: "quote_order_fields",
        availability: "wired",
        reads: "crm_quotes ordered_at, manufacturer order ref/url, or an ordered status",
      },
      {
        id: "bookkeeping_order_fields",
        availability: "wired",
        reads: "crm_quote_bookkeeping_entries manufacturer order ref/url",
      },
      {
        id: "email_intake_order",
        availability: "wired",
        reads: "crm_email_intake_events ORDER_CONFIRMED that was applied",
      },
      {
        id: "vendor_order_records",
        availability: "wired",
        reads: "crm_vendor_order_drafts. Drafts are not placed orders; only a recorded manufacturer order ref clears this source.",
      },
    ],
    clearsWhen: "A manufacturer order ref, URL, ordered timestamp, or applied order-confirmation is on file. A review-only portal draft does not clear it.",
  },
  {
    stage: "shipping_unconfirmed",
    eventType: SHIPPING_EVENT,
    kind: "post-sale",
    trigger: "A sold contract has an order and no received date, and that order is at least 24 hours old.",
    sources: [
      {
        id: "shipping_notices",
        availability: "wired",
        reads: "crm_shipping_notices ship date or tracking number for the order ref",
      },
      {
        id: "email_intake_shipped",
        availability: "wired",
        reads: "crm_email_intake_events SHIPPED or DELIVERED that was applied, including what manufacturer order bots recorded",
      },
      {
        id: "inbox_live",
        availability: "stub",
        reads: "Live search of the 805 Shutters inbox (805shutters@gmail.com and 805@805shutters.com). Not wired from this cron.",
      },
    ],
    clearsWhen: "A stored ship or tracking notice matches the order. Until the live inbox can be searched, this stage does not text.",
  },
];

export function staffTextStage(eventType: string): StaffTextStage | null {
  return STAFF_TEXT_STAGES.find((stage) => stage.eventType === eventType) ?? null;
}

export function isManagedStaffText(eventType: string): boolean {
  return (MANAGED_STAFF_TEXT_EVENTS as readonly string[]).includes(eventType);
}

export function staffTextAlertsEnabled(env: { STAFF_TEXT_ALERTS_ENABLED?: string }): boolean {
  return env.STAFF_TEXT_ALERTS_ENABLED?.trim() === "true";
}

export function staffTextCap(env: { STAFF_TEXT_ALERTS_MAX_PER_RUN?: string }): number {
  const raw = env.STAFF_TEXT_ALERTS_MAX_PER_RUN?.trim();
  if (!raw) return DEFAULT_STAFF_TEXT_CAP;
  if (!/^\d+$/.test(raw)) return DEFAULT_STAFF_TEXT_CAP;
  return Math.min(STAFF_TEXT_CAP_LIMIT, Number(raw));
}

export function staffTextGoLiveAt(env: { STAFF_TEXT_ALERTS_GOLIVE_AT?: string }): string {
  const raw = env.STAFF_TEXT_ALERTS_GOLIVE_AT?.trim();
  if (!raw) return DEFAULT_STAFF_TEXT_GOLIVE_AT;
  const parsed = Date.parse(raw);
  if (!Number.isFinite(parsed)) return DEFAULT_STAFF_TEXT_GOLIVE_AT;
  return new Date(parsed).toISOString();
}

export function resolveStaffTextRecipients(env: {
  MIKE_805_SALES_SMS_NUMBER?: string;
  JESSICA_805_SALES_SMS_NUMBER?: string;
}): { phones: string[]; disabled: boolean } {
  const phones: string[] = [];
  for (const raw of [env.MIKE_805_SALES_SMS_NUMBER, env.JESSICA_805_SALES_SMS_NUMBER]) {
    const phone = toE164(raw);
    if (phone && !phones.includes(phone)) phones.push(phone);
  }
  return { phones, disabled: phones.length === 0 };
}

export function isStaffTextRecipient(phone: string, env: {
  MIKE_805_SALES_SMS_NUMBER?: string;
  JESSICA_805_SALES_SMS_NUMBER?: string;
}): boolean {
  const normalized = toE164(phone);
  if (!normalized) return false;
  return resolveStaffTextRecipients(env).phones.includes(normalized);
}

export type QuoteSendInput = {
  sentAt?: string | null;
  sentVia?: string | null;
  status?: string | null;
  attempts?: readonly { channel?: string | null; state?: string | null }[];
};

/** A quote counts as sent once any SMS/phone or email delivery was recorded. */
export function quoteWasSent(input: QuoteSendInput): boolean {
  if (input.sentAt) return true;
  const via = (input.sentVia || "").trim().toLowerCase();
  if (via === "both" || via === "email+sms" || via === "sms+email") return true;
  if (SMS_CHANNELS.has(via) || EMAIL_CHANNELS.has(via)) return true;
  if ((input.status || "").trim().toLowerCase() === "sent") return true;
  return (input.attempts || []).some((attempt) => {
    if ((attempt.state || "").trim().toLowerCase() !== "sent") return false;
    const channel = (attempt.channel || "").trim().toLowerCase();
    return SMS_CHANNELS.has(channel) || EMAIL_CHANNELS.has(channel);
  });
}

export type CustomerIdentity = {
  phones: string[];
  emails: string[];
  jobIds: string[];
  nameAddress: string | null;
};

export function normalizeEmail(value: string | null | undefined): string | null {
  const email = (value || "").trim().toLowerCase();
  if (!email.includes("@") || email.length > 320) return null;
  return email;
}

export function nameAddressKey(name: string | null | undefined, address: string | null | undefined): string | null {
  const normalizedName = (name || "")
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  const normalizedAddress = (address || "").toLowerCase().replace(/[^a-z0-9\s]/g, " ").replace(/\s+/g, " ").trim();
  if (normalizedName.length < 3 || normalizedAddress.length < 5) return null;
  return `${normalizedName}|${normalizedAddress}`;
}

export function identitiesMatch(left: CustomerIdentity, right: CustomerIdentity): boolean {
  if (left.jobIds.some((id) => right.jobIds.includes(id))) return true;
  if (left.phones.some((phone) => right.phones.includes(phone))) return true;
  if (left.emails.some((email) => right.emails.includes(email))) return true;
  return Boolean(left.nameAddress && left.nameAddress === right.nameAddress);
}

export function customerKey(identity: CustomerIdentity): string {
  if (identity.phones[0]) return `phone:${identity.phones[0]}`;
  if (identity.emails[0]) return `email:${identity.emails[0]}`;
  if (identity.nameAddress) return `address:${identity.nameAddress}`;
  if (identity.jobIds[0]) return `job:${identity.jobIds[0]}`;
  return "unknown";
}

export function decidePreSaleQuoteReminder(input: {
  candidate: CustomerIdentity;
  candidateSent: boolean;
  history: readonly { identity: CustomerIdentity; sent: boolean }[];
  alreadyAlerted: boolean;
}): { action: "text" | "suppress"; reason: string } {
  if (input.alreadyAlerted) return { action: "suppress", reason: "This customer was already reminded." };
  if (input.candidateSent) return { action: "suppress", reason: "This quote was already sent." };
  const sentBefore = input.history.some((row) => row.sent && identitiesMatch(input.candidate, row.identity));
  if (sentBefore) return { action: "suppress", reason: "A quote was already sent to this customer." };
  return { action: "text", reason: "No quote has been sent to this customer." };
}

export function decideStageCheck(
  stage: StaffTextStage,
  results: Record<string, SourceResult>,
): { action: "text" | "clear" | "unverified"; reason: string } {
  const found = stage.sources.find((source) => results[source.id] === "found");
  if (found) return { action: "clear", reason: `${found.id} found the item.` };
  const blocked = stage.sources.find((source) => {
    const result = results[source.id];
    return !result || result === "error" || result === "unreachable";
  });
  if (blocked) {
    return { action: "unverified", reason: `${blocked.id} ${results[blocked.id] || "was not checked"}.` };
  }
  return { action: "text", reason: "Every source finished and the item is still missing." };
}

export type NormalizedJob = {
  jobId: string;
  phone: string | null;
  email: string | null;
  customerName: string | null;
  address: string | null;
  depositPaid: number | null;
};

export type NormalizedQuote = QuoteSendInput & {
  quoteId: string;
  jobId: string | null;
  customerName?: string | null;
  phone?: string | null;
  email?: string | null;
  address?: string | null;
  soldAt?: string | null;
  signedAt?: string | null;
  orderedAt?: string | null;
  receivedAt?: string | null;
  manufacturerOrderRef?: string | null;
  manufacturerOrderUrl?: string | null;
  depositRequired?: number | null;
};

export type SentStaffAlert = {
  jobId: string | null;
  eventType: string;
  status: string;
  customerKey?: string | null;
};

export type LedgerPayment = { jobId: string | null; quoteId: string | null; amount: number };
export type OrderRecord = { jobId: string | null; quoteId: string | null; orderRef: string | null; orderUrl: string | null };
export type IntakeEvent = {
  jobId: string | null;
  quoteId: string | null;
  eventType: string;
  applied: boolean;
  orderRef: string | null;
};
export type ShipNotice = { orderRef: string; tracking: string | null; shipDate: string | null };

export type StaffTextContext = {
  historyLoaded: boolean;
  jobs: NormalizedJob[];
  quotes: NormalizedQuote[];
  sentAlerts: SentStaffAlert[];
  payments: LedgerPayment[];
  paymentsLoaded: boolean;
  bookkeeping: OrderRecord[];
  bookkeepingLoaded: boolean;
  intake: IntakeEvent[];
  intakeLoaded: boolean;
  vendorOrderRefs: OrderRecord[];
  vendorLoaded: boolean;
  notices: ShipNotice[];
  noticesLoaded: boolean;
};

export function emptyStaffTextContext(): StaffTextContext {
  return {
    historyLoaded: false,
    jobs: [],
    quotes: [],
    sentAlerts: [],
    payments: [],
    paymentsLoaded: false,
    bookkeeping: [],
    bookkeepingLoaded: false,
    intake: [],
    intakeLoaded: false,
    vendorOrderRefs: [],
    vendorLoaded: false,
    notices: [],
    noticesLoaded: false,
  };
}

export type StaffTextCandidate = {
  jobId: string;
  quoteId: string | null;
  customer: string;
  jobNumber: string;
  eventType: string;
  openHours: number;
  openedAt: string;
};

export type StaffTextPlan = {
  send: StaffTextCandidate[];
  digest: { total: number; counts: Record<string, number> } | null;
  deduped: number;
  suppressed: number;
  unverified: Array<{ jobId: string; quoteId: string | null; eventType: string; stage: string; detail: string }>;
};

function jobIdentity(job: NormalizedJob, quotes: readonly NormalizedQuote[]): CustomerIdentity {
  const phones = new Set<string>();
  const emails = new Set<string>();
  const addPhone = (value: string | null | undefined) => {
    const phone = toE164(value);
    if (phone) phones.add(phone);
  };
  const addEmail = (value: string | null | undefined) => {
    const email = normalizeEmail(value);
    if (email) emails.add(email);
  };
  addPhone(job.phone);
  addEmail(job.email);
  let name = job.customerName;
  let address = job.address;
  for (const quote of quotes) {
    if (quote.jobId !== job.jobId) continue;
    addPhone(quote.phone);
    addEmail(quote.email);
    name = name || quote.customerName || null;
    address = address || quote.address || null;
  }
  return {
    phones: [...phones],
    emails: [...emails],
    jobIds: [job.jobId],
    nameAddress: nameAddressKey(name, address),
  };
}

function quoteIdentity(quote: NormalizedQuote, jobs: readonly NormalizedJob[]): CustomerIdentity {
  const job = jobs.find((item) => item.jobId === quote.jobId) || null;
  const base = job
    ? jobIdentity(job, [quote])
    : {
        phones: [toE164(quote.phone)].filter((phone): phone is string => Boolean(phone)),
        emails: [normalizeEmail(quote.email)].filter((email): email is string => Boolean(email)),
        jobIds: quote.jobId ? [quote.jobId] : [],
        nameAddress: nameAddressKey(quote.customerName, quote.address),
      };
  return base;
}

function sameWork(row: { jobId: string | null; quoteId: string | null }, candidate: StaffTextCandidate): boolean {
  if (row.quoteId && candidate.quoteId && row.quoteId === candidate.quoteId) return true;
  return Boolean(row.jobId && row.jobId === candidate.jobId);
}

function orderRefFor(candidate: StaffTextCandidate, context: StaffTextContext): string | null {
  const quote = context.quotes.find((item) => item.quoteId === candidate.quoteId || item.jobId === candidate.jobId);
  if (quote?.manufacturerOrderRef) return quote.manufacturerOrderRef;
  const book = context.bookkeeping.find((item) => sameWork(item, candidate) && item.orderRef);
  return book?.orderRef || null;
}

export function sourceResultsFor(candidate: StaffTextCandidate, context: StaffTextContext): Record<string, SourceResult> {
  if (candidate.eventType === DEPOSIT_EVENT) {
    const paidOnJob = context.jobs.some((job) => job.jobId === candidate.jobId && Number(job.depositPaid) > 0.005);
    const paidOnLedger = context.payments.some((payment) => sameWork(payment, candidate) && Number(payment.amount) > 0.005);
    return {
      job_deposit_paid: context.historyLoaded ? (paidOnJob ? "found" : "missing") : "error",
      ledger_payments: context.paymentsLoaded ? (paidOnLedger ? "found" : "missing") : "error",
    };
  }
  if (candidate.eventType === ORDER_EVENT) {
    const quote = context.quotes.find((item) => item.quoteId === candidate.quoteId) || context.quotes.find((item) => item.jobId === candidate.jobId);
    const quoteFound = Boolean(
      quote
      && (quote.orderedAt || quote.manufacturerOrderRef || quote.manufacturerOrderUrl || ORDERED_STATUSES.has((quote.status || "").toLowerCase())),
    );
    const bookFound = context.bookkeeping.some((item) => sameWork(item, candidate) && (item.orderRef || item.orderUrl));
    const intakeFound = context.intake.some((item) => item.applied && item.eventType === "ORDER_CONFIRMED" && (sameWork(item, candidate) || (item.orderRef && item.orderRef === orderRefFor(candidate, context))));
    const vendorFound = context.vendorOrderRefs.some((item) => sameWork(item, candidate) && Boolean(item.orderRef));
    return {
      quote_order_fields: context.historyLoaded ? (quoteFound ? "found" : "missing") : "error",
      bookkeeping_order_fields: context.bookkeepingLoaded ? (bookFound ? "found" : "missing") : "error",
      email_intake_order: context.intakeLoaded ? (intakeFound ? "found" : "missing") : "error",
      vendor_order_records: context.vendorLoaded ? (vendorFound ? "found" : "missing") : "error",
    };
  }
  if (candidate.eventType === SHIPPING_EVENT) {
    const ref = orderRefFor(candidate, context);
    const noticeFound = context.notices.some((notice) => ref && notice.orderRef === ref && (notice.tracking || notice.shipDate));
    const shipped = context.intake.some((item) => item.applied && (item.eventType === "SHIPPED" || item.eventType === "DELIVERED") && (sameWork(item, candidate) || (ref && item.orderRef === ref)));
    return {
      shipping_notices: context.noticesLoaded ? (noticeFound ? "found" : "missing") : "error",
      email_intake_shipped: context.intakeLoaded ? (shipped ? "found" : "missing") : "error",
      inbox_live: "unreachable",
    };
  }
  return {};
}

function blocksSend(row: SentStaffAlert): boolean {
  return row.status === "sent" || row.status === "held";
}

function alertBlocksCandidate(row: SentStaffAlert, candidate: StaffTextCandidate, candidateKey: string, sentKeys: Set<string>): boolean {
  if (!blocksSend(row) || row.eventType !== candidate.eventType) return false;
  if (row.jobId && row.jobId === candidate.jobId) return true;
  if (candidate.eventType === PRE_SALE_EVENT && (row.customerKey === candidateKey || sentKeys.has(candidateKey))) return true;
  return false;
}

export function buildStaffTextPlan(input: {
  enabled: boolean;
  recipients: readonly string[];
  cap: number;
  goLiveAt: string;
  candidates: readonly StaffTextCandidate[];
  context: StaffTextContext;
}): StaffTextPlan {
  const plan: StaffTextPlan = { send: [], digest: null, deduped: 0, suppressed: 0, unverified: [] };
  if (!input.enabled || input.recipients.length === 0) return plan;
  const goLive = Date.parse(input.goLiveAt);
  const sentKeys = new Set<string>();
  for (const row of input.context.sentAlerts) {
    if (row.eventType !== PRE_SALE_EVENT || !blocksSend(row)) continue;
    if (row.customerKey) sentKeys.add(row.customerKey);
    const job = input.context.jobs.find((item) => item.jobId === row.jobId);
    if (job) sentKeys.add(customerKey(jobIdentity(job, input.context.quotes)));
  }
  const digestCounts: Record<string, number> = {};
  const seenFresh = new Set<string>();
  const fresh: StaffTextCandidate[] = [];
  const stale: StaffTextCandidate[] = [];

  for (const candidate of input.candidates) {
    const stage = staffTextStage(candidate.eventType);
    const job = input.context.jobs.find((item) => item.jobId === candidate.jobId);
    const identity = job
      ? jobIdentity(job, input.context.quotes)
      : { phones: [], emails: [], jobIds: [candidate.jobId], nameAddress: null };
    const key = customerKey(identity);
    const already = input.context.sentAlerts.some((row) => alertBlocksCandidate(row, candidate, key, sentKeys));
    if (already) {
      plan.deduped += 1;
      continue;
    }
    if (candidate.eventType === PRE_SALE_EVENT) {
      if (!input.context.historyLoaded || !job) {
        plan.unverified.push({ jobId: candidate.jobId, quoteId: candidate.quoteId, eventType: candidate.eventType, stage: "quote_not_sent", detail: "Quote-send history could not be checked." });
        continue;
      }
      const history = input.context.quotes.map((quote) => ({ identity: quoteIdentity(quote, input.context.jobs), sent: quoteWasSent(quote) }));
      const own = input.context.quotes.some((quote) => quote.jobId === candidate.jobId && quoteWasSent(quote));
      const sold = input.context.quotes.some((quote) => quote.jobId === candidate.jobId && (quote.soldAt || quote.signedAt || SOLD_STATUSES.has((quote.status || "").toLowerCase())));
      if (sold) {
        plan.suppressed += 1;
        continue;
      }
      const decision = decidePreSaleQuoteReminder({ candidate: identity, candidateSent: own, history, alreadyAlerted: sentKeys.has(key) });
      if (decision.action === "suppress") {
        plan.suppressed += 1;
        continue;
      }
    } else if (stage?.kind === "post-sale") {
      const quote = input.context.quotes.find((item) => item.quoteId === candidate.quoteId) || input.context.quotes.find((item) => item.jobId === candidate.jobId);
      const sold = Boolean(quote && (quote.soldAt || quote.signedAt || SOLD_STATUSES.has((quote.status || "").toLowerCase())));
      if (input.context.historyLoaded && !sold) {
        plan.suppressed += 1;
        continue;
      }
      if (candidate.eventType === DEPOSIT_EVENT) {
        const required = Number(quote?.depositRequired || 0);
        if (input.context.historyLoaded && required <= 0.005) {
          plan.suppressed += 1;
          continue;
        }
      }
      const results = sourceResultsFor(candidate, input.context);
      const decision = decideStageCheck(stage, results);
      if (decision.action === "clear") {
        plan.suppressed += 1;
        continue;
      }
      if (decision.action === "unverified") {
        plan.unverified.push({ jobId: candidate.jobId, quoteId: candidate.quoteId, eventType: candidate.eventType, stage: stage.stage, detail: decision.reason });
        continue;
      }
    }
    if (Date.parse(candidate.openedAt) < goLive) stale.push(candidate);
    else fresh.push(candidate);
    if (candidate.eventType === PRE_SALE_EVENT) sentKeys.add(key);
  }

  const perItem = input.recipients.length;
  let used = 0;
  const digestAlready = input.context.sentAlerts.some((row) => row.eventType === STAFF_DIGEST_EVENT && blocksSend(row));
  if (!digestAlready) {
    for (const candidate of stale) {
      digestCounts[candidate.eventType] = (digestCounts[candidate.eventType] || 0) + 1;
    }
    const total = Object.values(digestCounts).reduce((sum, count) => sum + count, 0);
    if (total > 0 && used + perItem <= input.cap) {
      plan.digest = { total, counts: digestCounts };
      used += perItem;
    }
  } else {
    plan.deduped += stale.length;
  }

  for (const candidate of fresh) {
    const identity = input.context.jobs.find((item) => item.jobId === candidate.jobId);
    const key = identity ? customerKey(jobIdentity(identity, input.context.quotes)) : `job:${candidate.jobId}`;
    const dedupeId = candidate.eventType === PRE_SALE_EVENT ? `${candidate.eventType}:${key}` : `${candidate.eventType}:${candidate.jobId}`;
    if (seenFresh.has(dedupeId)) {
      plan.deduped += 1;
      continue;
    }
    if (used + perItem > input.cap) continue;
    seenFresh.add(dedupeId);
    plan.send.push(candidate);
    used += perItem;
  }
  return plan;
}

export function staffDigestText(counts: Record<string, number>): string {
  const labels: Record<string, string> = {
    [PRE_SALE_EVENT]: "quotes never sent",
    [ORDER_EVENT]: "orders not entered",
    [DEPOSIT_EVENT]: "deposits missing",
    [SHIPPING_EVENT]: "shipments unconfirmed",
  };
  const parts = Object.entries(counts)
    .filter(([, count]) => count > 0)
    .map(([eventType, count]) => `${count} ${labels[eventType] || "items"}`);
  const body = parts.join("; ") || "overdue items";
  return `805 REMINDER | Backlog before go-live: ${body}. No individual texts for those.`;
}

export function verificationDedupeKey(jobId: string, stage: string): string {
  return `staff-text-v2:${stage}:${jobId}`;
}
