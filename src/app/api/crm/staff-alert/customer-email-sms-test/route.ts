import { NextRequest, NextResponse } from "next/server";
import { quoterServiceGuard } from "@/lib/crm/quoter-service-auth";
import { bearerToken, secretsMatch, type StaffAlertRecord } from "@/lib/crm/staff-alert";
import {
  createMemoryCustomerEmailAlerts,
  createMemoryStaffAlertReplyLog,
  handle805StaffSmsInbound,
  inboundHttpResponse,
  type StaffSmsReplyDeps,
} from "@/lib/crm/staff-email-sms-reply";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function text(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed || null;
}

function alertFromBody(value: unknown): StaffAlertRecord | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  const customer = text(record.customer);
  const jobNumber = text(record.job_number);
  const replyCode = text(record.reply_code);
  const fromAddress = text(record.from_address)?.toLowerCase() || null;
  const messageId = text(record.email_message_id);
  const summary = text(record.summary);
  const phones = Array.isArray(record.recipient_phones) ? record.recipient_phones.filter((phone) => typeof phone === "string") : [];
  if (!customer || !jobNumber || !replyCode || !fromAddress || !messageId || !summary || phones.length === 0) return null;
  const sentAt = text(record.sent_at) || "2026-01-16T18:00:00.000Z";
  return {
    id: text(record.id) || "00000000-0000-4000-8000-000000000001",
    status: "sent",
    customer,
    job_number: jobNumber,
    missing: ["response"],
    from_bot: "customer-email-test",
    event_type: "customer_email",
    dedupe_key: "customer-email-test",
    deliver_at: null,
    sent_at: sentAt,
    twilio_sids: ["SMtest"],
    error: null,
    claim_token: null,
    claimed_at: null,
    lease_until: null,
    email_message_id: messageId,
    email_thread_id: text(record.email_thread_id),
    from_address: fromAddress,
    summary,
    reply_code: replyCode.toUpperCase(),
    recipient_phones: phones,
    email_subject: text(record.email_subject),
    answered_at: text(record.answered_at),
    answered_by: null,
    created_at: sentAt,
  };
}

/**
 * Protected dry run of a staff SMS reply. It builds the customer email and
 * returns it. It does not send mail and does not write customer or job data.
 * dry_run in the body cannot turn the send back on.
 */
export async function POST(request: NextRequest) {
  const quoterDenied = quoterServiceGuard(request);
  if (quoterDenied) return quoterDenied;
  const secret = process.env.CRON_SECRET?.trim() || "";
  if (!secret) return NextResponse.json({ error: "Cron secret is not configured." }, { status: 503 });
  const provided = bearerToken(request.headers.get("authorization"));
  if (!provided || !secretsMatch(provided, secret)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  let payload: unknown;
  try {
    payload = await request.json();
  } catch {
    return NextResponse.json({ error: "A JSON object is required." }, { status: 400 });
  }
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    return NextResponse.json({ error: "A JSON object is required." }, { status: 400 });
  }
  const body = payload as Record<string, unknown>;
  const from = text(body.from);
  const message = typeof body.body === "string" ? body.body : "";
  const messageSid = text(body.message_sid) || "SMdryrun";
  if (!from) return NextResponse.json({ error: "from is required." }, { status: 400 });
  if ("alert" in body && body.alert != null && !alertFromBody(body.alert)) {
    return NextResponse.json({ error: "alert is incomplete." }, { status: 400 });
  }
  const alert = alertFromBody(body.alert);
  const form = new URLSearchParams({ From: from, Body: message, MessageSid: messageSid });
  const inbound = new NextRequest("https://www.805shutters.com/api/twilio/805-staff-sms/inbound/", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: form.toString(),
  });
  const deps: StaffSmsReplyDeps = {
    now: () => new Date(),
    env: process.env,
    alerts: createMemoryCustomerEmailAlerts(alert ? [alert] : []),
    replies: createMemoryStaffAlertReplyLog(),
    sendReply: async () => {
      throw new Error("Dry run tried to send mail.");
    },
    logJob: async () => {
      throw new Error("Dry run tried to write a job.");
    },
    dryRun: true,
    skipSignature: true,
  };
  const outcome = await handle805StaffSmsInbound(inbound, deps);
  const twiml = await inboundHttpResponse(outcome).text();
  return NextResponse.json({
    dry_run: true,
    sent: false,
    http_status: outcome.httpStatus,
    twiml,
    email: outcome.email
      ? {
          from: outcome.email.from,
          to: outcome.email.to,
          reply_to: outcome.email.replyTo,
          subject: outcome.email.subject,
          text: outcome.email.text,
          html: outcome.email.html,
          headers: outcome.email.headers,
          thread_id: outcome.email.threadId,
        }
      : null,
    job_activity: outcome.jobActivity,
  });
}
