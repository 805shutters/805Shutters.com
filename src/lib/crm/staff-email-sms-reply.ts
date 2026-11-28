import { NextRequest, NextResponse } from "next/server";
import type { SupabaseClient } from "@supabase/supabase-js";
import { sendEmail } from "@/lib/notify/email";
import { isValidTwilioWebhookSignature } from "@/lib/notify/twilio";
import { toE164 } from "@/lib/notify/phone";
import { getSupabaseServiceClient } from "@/lib/supabase-server";
import {
  CUSTOMER_EMAIL_EVENT,
  CUSTOMER_EMAIL_REPLY_WINDOW_MS,
  createSupabaseStaffAlertStore,
  read805StaffAlertTwilio,
  type StaffAlertRecord,
  type StaffAlertStore,
} from "@/lib/crm/staff-alert";

export const CUSTOMER_REPLY_FROM = "805 Shutters <805@805shutters.com>";
export const CUSTOMER_REPLY_MAILBOX = "805@805shutters.com";
function replyCodePattern(): RegExp {
  return /code\s*:\s*([ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{4})(?![A-Za-z0-9])/gi;
}
const JOB_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

type Env = Record<string, string | undefined>;
type Replier = "Mike" | "Jessica";

export type CustomerEmailAlertLookup = Pick<
  StaffAlertStore,
  "findByReplyCode" | "findLatestOpenCustomerEmail" | "markAnswered"
>;

export type BuiltCustomerReplyEmail = {
  from: string;
  to: string;
  replyTo: string;
  subject: string;
  text: string;
  html: string;
  headers: { "In-Reply-To": string; References: string };
  threadId: string | null;
};

export type StaffReplyJobActivity = {
  entity_type: "job" | "system";
  entity_id: string | null;
  action: "customer_email.sms_reply";
  actor_email: string;
  after_data: {
    customer: string;
    job_number: string;
    reply: string;
    replied_by: Replier;
    provider_message_id: string | null;
  };
  metadata: {
    alert_id: string;
    twilio_message_sid: string;
    source: "805-staff-sms";
  };
};

export type StaffReplyLogInput = {
  customer: string;
  jobNumber: string;
  reply: string;
  replier: Replier;
  providerMessageId: string | null;
  alertId: string;
  messageSid: string;
};

type ReplyClaim =
  | { status: "new" }
  | { status: "duplicate"; message: string };

export type StaffAlertReplyLog = {
  find(twilioMessageSid: string): Promise<{ message: string } | null>;
  claim(input: { twilioMessageSid: string; fromPhone: string; replyText: string; alertId: string }): Promise<ReplyClaim>;
  finish(twilioMessageSid: string, input: { status: "sent" | "failed"; message: string; providerMessageId: string | null }): Promise<void>;
};

export type StaffSmsReplyDeps = {
  now: () => Date;
  env: Env;
  alerts: CustomerEmailAlertLookup | null;
  replies: StaffAlertReplyLog | null;
  sendReply: (email: BuiltCustomerReplyEmail, messageSid: string) => Promise<{ ok: true; id: string } | { ok: false; error: string }>;
  logJob: (input: StaffReplyLogInput) => Promise<void>;
  dryRun: boolean;
  skipSignature: boolean;
};

export type StaffSmsInboundResult = {
  httpStatus: number;
  xml: boolean;
  text: string;
  email: BuiltCustomerReplyEmail | null;
  jobActivity: StaffReplyJobActivity | null;
  sent: boolean;
  dryRun: boolean;
};

const ACTOR_EMAIL: Record<Replier, string> = {
  Mike: "mike@805shutters.com",
  Jessica: "jessica@805shutters.com",
};

function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function escapeXml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}

/** Whole-message Advanced Opt-Out keywords. These are never customer replies. */
export function isTwilioAdvancedOptOut(body: string): boolean {
  const compact = body.trim().replace(/[.!]+$/g, "").trim().replace(/\s+/g, " ");
  return /^(stop|stop all|stopall|unsubscribe|unsubscribe all|cancel|end|end all|quit|revoke|opt out|optout|start|yes|unstop|help|info)$/i.test(compact);
}

export function extractReplyCode(body: string): string | null {
  const matches = [...body.matchAll(replyCodePattern())];
  const last = matches.at(-1);
  return last?.[1] ? last[1].toUpperCase() : null;
}

export function replyTextWithoutCode(body: string): string {
  return body.replace(replyCodePattern(), " ").replace(/\s+/g, " ").trim();
}

export function staffSmsSender(env: Env, from: string): { name: Replier; phone: string } | null {
  const phone = toE164(from);
  if (!phone) return null;
  if (phone === toE164(env.MIKE_805_SALES_SMS_NUMBER)) return { name: "Mike", phone };
  if (phone === toE164(env.JESSICA_805_SALES_SMS_NUMBER)) return { name: "Jessica", phone };
  return null;
}

export function staffEmailSignature(replier: Replier): { text: string; html: string } {
  return {
    text: `${replier}\n805 Shutters\n805@805shutters.com\n805shutters.com`,
    html: `${escapeHtml(replier)}<br><strong>805 Shutters</strong><br><a href="mailto:805@805shutters.com">805@805shutters.com</a><br><a href="https://805shutters.com">805shutters.com</a>`,
  };
}

export function customerReplySubject(original: string | null | undefined): string {
  const subject = (original || "Your message to 805 Shutters").replace(/[\r\n]+/g, " ").trim() || "Your message to 805 Shutters";
  return /^re:/i.test(subject) ? subject : `Re: ${subject}`;
}

export function buildCustomerReplyEmail(input: {
  to: string;
  subject: string | null;
  replyText: string;
  replier: Replier;
  messageId: string;
  threadId: string | null;
}): BuiltCustomerReplyEmail {
  const signature = staffEmailSignature(input.replier);
  const reply = input.replyText.trim();
  return {
    from: CUSTOMER_REPLY_FROM,
    to: input.to,
    replyTo: CUSTOMER_REPLY_MAILBOX,
    subject: customerReplySubject(input.subject),
    text: `${reply}\n\n${signature.text}`,
    html: `<div style="font-family:Arial,Helvetica,sans-serif;color:#111;max-width:640px;margin:auto;padding:28px 18px"><p style="font-size:15px;line-height:1.65;white-space:pre-wrap">${escapeHtml(reply)}</p><p style="font-size:15px;line-height:1.65;margin-top:24px">${signature.html}</p></div>`,
    headers: {
      "In-Reply-To": input.messageId,
      References: input.messageId,
    },
    threadId: input.threadId,
  };
}

/**
 * Resend threads on In-Reply-To and References, the same way quote-hub mail does.
 * email_thread_id is the Gmail thread id. It stays on the built email for a Gmail
 * send and is not a Resend field.
 */
export async function sendCustomerReplyViaResend(
  email: BuiltCustomerReplyEmail,
  messageSid: string,
): Promise<{ ok: true; id: string } | { ok: false; error: string }> {
  const result = await sendEmail({
    to: email.to,
    from: email.from,
    replyTo: email.replyTo,
    subject: email.subject,
    text: email.text,
    html: email.html,
    headers: email.headers,
    idempotencyKey: `805-staff-sms-reply/${messageSid}`,
  });
  if (result.sent) return { ok: true, id: result.id || "" };
  if (result.skipped) return { ok: false, error: "Email is not configured." };
  return { ok: false, error: "That reply could not be sent." };
}

export function buildStaffReplyJobActivity(input: StaffReplyLogInput, jobId: string | null): StaffReplyJobActivity {
  return {
    entity_type: jobId ? "job" : "system",
    entity_id: jobId,
    action: "customer_email.sms_reply",
    actor_email: ACTOR_EMAIL[input.replier],
    after_data: {
      customer: input.customer,
      job_number: input.jobNumber,
      reply: input.reply,
      replied_by: input.replier,
      provider_message_id: input.providerMessageId,
    },
    metadata: {
      alert_id: input.alertId,
      twilio_message_sid: input.messageSid,
      source: "805-staff-sms",
    },
  };
}

export async function logStaffReplyOnJob(client: SupabaseClient | null, input: StaffReplyLogInput): Promise<void> {
  if (!client) throw new Error("Staff alert log is unavailable.");
  let jobId: string | null = null;
  const quote = await client.from("crm_quotes").select("job_id").eq("quote_number", input.jobNumber).limit(1).maybeSingle();
  if (quote.error) throw new Error(quote.error.message);
  const quoteJob = quote.data && typeof quote.data.job_id === "string" ? quote.data.job_id : null;
  if (quoteJob) jobId = quoteJob;
  if (!jobId) {
    const sales = await client.from("sales_quotes").select("created_job_id").eq("quote_number", input.jobNumber).limit(1).maybeSingle();
    if (sales.error) throw new Error(sales.error.message);
    const salesJob = sales.data && typeof sales.data.created_job_id === "string" ? sales.data.created_job_id : null;
    if (salesJob) jobId = salesJob;
  }
  if (!jobId && JOB_ID.test(input.jobNumber)) {
    const job = await client.from("crm_jobs").select("id").eq("id", input.jobNumber).maybeSingle();
    if (job.error) throw new Error(job.error.message);
    if (job.data && typeof job.data.id === "string") jobId = job.data.id;
  }
  const activity = buildStaffReplyJobActivity(input, jobId);
  const { error } = await client.from("crm_activity_events").insert({
    actor_email: activity.actor_email,
    entity_type: activity.entity_type,
    entity_id: activity.entity_id,
    action: activity.action,
    after_data: activity.after_data,
    metadata: activity.metadata,
  });
  if (error) throw new Error(error.message);
}

export function staffSmsWebhookUrl(request: NextRequest, env: Env): string {
  const pinned = env.TWILIO_805_STAFF_SMS_INBOUND_URL?.trim();
  return pinned || request.url;
}

function cloneAlert(row: StaffAlertRecord): StaffAlertRecord {
  return {
    ...row,
    missing: [...row.missing],
    twilio_sids: [...row.twilio_sids],
    recipient_phones: [...row.recipient_phones],
  };
}

export function createMemoryCustomerEmailAlerts(rows: StaffAlertRecord[]): CustomerEmailAlertLookup & { rows: StaffAlertRecord[] } {
  return {
    rows,
    async findByReplyCode(code, phone) {
      const matches = rows.filter((row) =>
        row.event_type === CUSTOMER_EMAIL_EVENT
        && row.status === "sent"
        && row.reply_code === code
        && row.recipient_phones.includes(phone));
      matches.sort((left, right) => (right.sent_at || "").localeCompare(left.sent_at || "") || right.id.localeCompare(left.id));
      return matches[0] ? cloneAlert(matches[0]) : null;
    },
    async findLatestOpenCustomerEmail(phone, sinceIso) {
      const since = Date.parse(sinceIso);
      const matches = rows.filter((row) =>
        row.event_type === CUSTOMER_EMAIL_EVENT
        && row.status === "sent"
        && !row.answered_at
        && !!row.sent_at
        && Date.parse(row.sent_at) >= since
        && row.recipient_phones.includes(phone));
      matches.sort((left, right) => (right.sent_at || "").localeCompare(left.sent_at || "") || right.id.localeCompare(left.id));
      return matches[0] ? cloneAlert(matches[0]) : null;
    },
    async markAnswered(id, answeredBy, answeredAt) {
      const row = rows.find((item) => item.id === id && !item.answered_at);
      if (!row) return false;
      row.answered_at = answeredAt;
      row.answered_by = answeredBy;
      return true;
    },
  };
}

export function createMemoryStaffAlertReplyLog(): StaffAlertReplyLog & {
  rows: Map<string, { status: "pending" | "sent" | "failed"; message: string }>;
} {
  const rows = new Map<string, { status: "pending" | "sent" | "failed"; message: string }>();
  return {
    rows,
    async find(twilioMessageSid) {
      const existing = rows.get(twilioMessageSid);
      if (!existing) return null;
      return { message: existing.message || "That reply is already being sent." };
    },
    async claim(input) {
      const existing = rows.get(input.twilioMessageSid);
      if (existing) return { status: "duplicate", message: existing.message || "That reply is already being sent." };
      rows.set(input.twilioMessageSid, { status: "pending", message: "" });
      return { status: "new" };
    },
    async finish(twilioMessageSid, input) {
      rows.set(twilioMessageSid, { status: input.status, message: input.message });
    },
  };
}

function uniqueViolation(error: { code?: string; message?: string } | null): boolean {
  if (!error) return false;
  return error.code === "23505" || /duplicate key|twilio_message_sid/i.test(error.message || "");
}

export function createSupabaseStaffAlertReplyLog(client: SupabaseClient | null): StaffAlertReplyLog | null {
  if (!client) return null;
  return {
    async find(twilioMessageSid) {
      const existing = await client
        .from("crm_staff_alert_replies")
        .select("outcome")
        .eq("twilio_message_sid", twilioMessageSid)
        .maybeSingle();
      if (existing.error) throw new Error(existing.error.message);
      if (!existing.data) return null;
      const outcome = typeof existing.data.outcome === "string" ? existing.data.outcome : "";
      return { message: outcome || "That reply is already being sent." };
    },
    async claim(input) {
      const { error } = await client.from("crm_staff_alert_replies").insert({
        twilio_message_sid: input.twilioMessageSid,
        from_phone: input.fromPhone,
        reply_text: input.replyText.slice(0, 4000),
        alert_id: input.alertId,
        status: "pending",
        outcome: "",
      });
      if (!error) return { status: "new" };
      if (!uniqueViolation(error)) throw new Error(error.message);
      const existing = await client
        .from("crm_staff_alert_replies")
        .select("outcome")
        .eq("twilio_message_sid", input.twilioMessageSid)
        .maybeSingle();
      if (existing.error) throw new Error(existing.error.message);
      const outcome = existing.data && typeof existing.data.outcome === "string" ? existing.data.outcome : "";
      return { status: "duplicate", message: outcome || "That reply is already being sent." };
    },
    async finish(twilioMessageSid, input) {
      const { error } = await client
        .from("crm_staff_alert_replies")
        .update({
          status: input.status,
          outcome: input.message,
          provider_message_id: input.providerMessageId,
        })
        .eq("twilio_message_sid", twilioMessageSid);
      if (error) throw new Error(error.message);
    },
  };
}

function result(partial: Partial<StaffSmsInboundResult> & Pick<StaffSmsInboundResult, "httpStatus" | "xml" | "text">): StaffSmsInboundResult {
  return {
    email: null,
    jobActivity: null,
    sent: false,
    dryRun: false,
    ...partial,
  };
}

function displayCustomer(alert: StaffAlertRecord): string {
  let name = alert.customer;
  const address = alert.from_address?.trim();
  if (address) name = name.replace(new RegExp(address.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "gi"), " ");
  const cleaned = name.replace(/[<>]/g, " ").replace(/\s+/g, " ").trim();
  return (cleaned || "the customer").slice(0, 80);
}

function twimlDocument(message: string): string {
  if (!message) return "<?xml version=\"1.0\" encoding=\"UTF-8\"?><Response></Response>";
  return `<?xml version="1.0" encoding="UTF-8"?><Response><Message>${escapeXml(message)}</Message></Response>`;
}

export function inboundHttpResponse(value: StaffSmsInboundResult): NextResponse {
  if (!value.xml) {
    return new NextResponse(value.text, {
      status: value.httpStatus,
      headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" },
    });
  }
  return new NextResponse(twimlDocument(value.text), {
    status: value.httpStatus,
    headers: { "content-type": "text/xml; charset=utf-8", "cache-control": "no-store" },
  });
}

const HELP = "No open customer email matched. Include the code from the text.";
const NEED_WORDS = "Add your answer before the code.";
const SEND_FAILED = "That reply could not be sent.";

export async function handle805StaffSmsInbound(
  request: NextRequest,
  deps: StaffSmsReplyDeps,
): Promise<StaffSmsInboundResult> {
  const raw = await request.text();
  const form = new URLSearchParams(raw);
  if (!deps.skipSignature) {
    const config = read805StaffAlertTwilio(deps.env);
    if (!config.ok) return result({ httpStatus: 503, xml: false, text: "805 Twilio credentials are not configured." });
    const valid = isValidTwilioWebhookSignature({
      authToken: config.authToken,
      webhookUrl: staffSmsWebhookUrl(request, deps.env),
      form,
      providedSignature: request.headers.get("x-twilio-signature"),
    });
    if (!valid) return result({ httpStatus: 403, xml: false, text: "Invalid Twilio signature." });
  }

  const sender = staffSmsSender(deps.env, form.get("From") || "");
  if (!sender) return result({ httpStatus: 200, xml: true, text: "", dryRun: deps.dryRun });
  const body = (form.get("Body") || "").slice(0, 5000);
  if (isTwilioAdvancedOptOut(body)) return result({ httpStatus: 200, xml: true, text: "", dryRun: deps.dryRun });
  if (!deps.alerts) return result({ httpStatus: 503, xml: false, text: "Staff alert log is unavailable." });

  const messageSid = (form.get("MessageSid") || "").trim();
  if (!messageSid) return result({ httpStatus: 200, xml: true, text: "That text is missing a message id.", dryRun: deps.dryRun });

  if (!deps.dryRun) {
    if (!deps.replies) return result({ httpStatus: 503, xml: false, text: "Staff alert log is unavailable." });
    const existing = await deps.replies.find(messageSid);
    if (existing) return result({ httpStatus: 200, xml: true, text: existing.message });
  }

  const code = extractReplyCode(body);
  let alert: StaffAlertRecord | null = null;
  if (code) {
    alert = await deps.alerts.findByReplyCode(code, sender.phone);
  } else {
    const since = new Date(deps.now().getTime() - CUSTOMER_EMAIL_REPLY_WINDOW_MS).toISOString();
    alert = await deps.alerts.findLatestOpenCustomerEmail(sender.phone, since);
  }
  if (!alert) return result({ httpStatus: 200, xml: true, text: HELP, dryRun: deps.dryRun });

  const replyText = replyTextWithoutCode(body).slice(0, 4000);
  if (!replyText) return result({ httpStatus: 200, xml: true, text: NEED_WORDS, dryRun: deps.dryRun });
  if (!alert.from_address || !alert.email_message_id) {
    return result({ httpStatus: 200, xml: true, text: "That alert cannot be answered by email.", dryRun: deps.dryRun });
  }

  const email = buildCustomerReplyEmail({
    to: alert.from_address,
    subject: alert.email_subject,
    replyText,
    replier: sender.name,
    messageId: alert.email_message_id,
    threadId: alert.email_thread_id,
  });
  const logInput: StaffReplyLogInput = {
    customer: alert.customer,
    jobNumber: alert.job_number,
    reply: replyText,
    replier: sender.name,
    providerMessageId: null,
    alertId: alert.id,
    messageSid,
  };
  const preview = buildStaffReplyJobActivity(logInput, null);
  const success = `Sent to ${displayCustomer(alert)}`;
  if (deps.dryRun) {
    return result({
      httpStatus: 200,
      xml: true,
      text: success,
      email,
      jobActivity: preview,
      sent: false,
      dryRun: true,
    });
  }
  const replies = deps.replies;
  if (!replies) return result({ httpStatus: 503, xml: false, text: "Staff alert log is unavailable." });
  const claim = await replies.claim({
    twilioMessageSid: messageSid,
    fromPhone: sender.phone,
    replyText,
    alertId: alert.id,
  });
  if (claim.status === "duplicate") {
    return result({ httpStatus: 200, xml: true, text: claim.message, dryRun: false });
  }

  const sent = await deps.sendReply(email, messageSid);
  if (!sent.ok) {
    const message = sent.error === "Email is not configured." ? sent.error : SEND_FAILED;
    await replies.finish(messageSid, { status: "failed", message, providerMessageId: null });
    return result({ httpStatus: 200, xml: true, text: message });
  }

  try {
    await deps.alerts.markAnswered(alert.id, sender.phone, deps.now().toISOString());
  } catch (error) {
    console.warn("[staff-email-sms] answer mark failed", error instanceof Error ? error.name : "Error");
  }
  const recorded: StaffReplyLogInput = { ...logInput, providerMessageId: sent.id || null };
  try {
    await deps.logJob(recorded);
  } catch (error) {
    console.warn("[staff-email-sms] job log failed", error instanceof Error ? error.name : "Error");
  }
  await replies.finish(messageSid, { status: "sent", message: success, providerMessageId: sent.id || null });
  return result({
    httpStatus: 200,
    xml: true,
    text: success,
    email,
    jobActivity: buildStaffReplyJobActivity(recorded, null),
    sent: true,
  });
}

export function defaultStaffSmsReplyDeps(): StaffSmsReplyDeps {
  const client = getSupabaseServiceClient();
  return {
    now: () => new Date(),
    env: process.env,
    alerts: createSupabaseStaffAlertStore(client),
    replies: createSupabaseStaffAlertReplyLog(client),
    sendReply: sendCustomerReplyViaResend,
    logJob: (input) => logStaffReplyOnJob(client, input),
    dryRun: false,
    skipSignature: false,
  };
}
