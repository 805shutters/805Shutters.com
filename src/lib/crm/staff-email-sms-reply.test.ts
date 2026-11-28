import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import type { SupabaseClient } from "@supabase/supabase-js";
import { POST as inboundPost } from "@/app/api/twilio/805-staff-sms/inbound/route";
import { POST as dryRunPost } from "@/app/api/crm/staff-alert/customer-email-sms-test/route";
import { twilioWebhookSignature } from "@/lib/notify/twilio";
import { DEDICATED_805_STAFF_SMS_FROM, DEDICATED_805_STAFF_SMS_SERVICE_SID } from "@/lib/notify/agent-staff-sms";
import { OWNER_ALERT_FROM_PHONE } from "@/lib/notify/owner-alert-routing";
import {
  buildCustomerReplyEmail,
  createMemoryCustomerEmailAlerts,
  createMemoryStaffAlertReplyLog,
  handle805StaffSmsInbound,
  inboundHttpResponse,
  isTwilioAdvancedOptOut,
  logStaffReplyOnJob,
  sendCustomerReplyViaResend,
  type StaffSmsReplyDeps,
} from "./staff-email-sms-reply";
import type { StaffAlertRecord } from "./staff-alert";

const WEBHOOK = "https://www.805shutters.com/api/twilio/805-staff-sms/inbound/";
const TOKEN = "test-token";
const MIKE = "+18055550101";
const JESSICA = "+18055550102";
const STRANGER = "+18055550999";
const ACCOUNT = `AC${"4".repeat(32)}`;
const SERVICE = `MG60d4${"a".repeat(28)}`;
const FROM = "+18055550199";
const NOW = "2026-01-20T18:00:00.000Z";

const baseEnv = {
  TWILIO_805_ACCOUNT_SID: ACCOUNT,
  TWILIO_805_AUTH_TOKEN: TOKEN,
  TWILIO_805_MESSAGING_SERVICE_SID: SERVICE,
  TWILIO_805_FROM_PHONE: FROM,
  MIKE_805_SALES_SMS_NUMBER: MIKE,
  JESSICA_805_SALES_SMS_NUMBER: JESSICA,
  TWILIO_ACCOUNT_SID: `AC${"2".repeat(32)}`,
  TWILIO_AUTH_TOKEN: "shared-token",
  TWILIO_MESSAGING_SERVICE_SID: `MG${"3".repeat(32)}`,
  TWILIO_FROM_PHONE: OWNER_ALERT_FROM_PHONE,
  VOICE_805_STAFF_SMS_ACCOUNT_SID: `AC${"8".repeat(32)}`,
  VOICE_805_STAFF_SMS_AUTH_TOKEN: "voice-token",
  VOICE_805_STAFF_SMS_MESSAGING_SERVICE_SID: DEDICATED_805_STAFF_SMS_SERVICE_SID,
  VOICE_805_STAFF_SMS_FROM: DEDICATED_805_STAFF_SMS_FROM,
};

function sampleAlert(overrides: Partial<StaffAlertRecord> = {}): StaffAlertRecord {
  return {
    id: "alert-1",
    status: "sent",
    customer: "Ada Lovelace",
    job_number: "805-100",
    missing: ["response"],
    from_bot: "mail-bot",
    event_type: "customer_email",
    dedupe_key: "k",
    deliver_at: null,
    sent_at: "2026-01-16T18:00:00.000Z",
    twilio_sids: ["SMa"],
    error: null,
    claim_token: null,
    claimed_at: null,
    lease_until: null,
    email_message_id: "<customer-1@mail.example>",
    email_thread_id: "thread-1",
    from_address: "ada@example.com",
    summary: "The color is wrong",
    reply_code: "K7Q2",
    recipient_phones: [MIKE, JESSICA],
    email_subject: "Shutter color",
    answered_at: null,
    answered_by: null,
    created_at: "2026-01-16T18:00:00.000Z",
    ...overrides,
  };
}

function signedRequest(fields: Record<string, string>, token = TOKEN, url = WEBHOOK) {
  const probe = new NextRequest(url, { method: "POST" });
  const form = new URLSearchParams(fields);
  return new NextRequest(probe.url, {
    method: "POST",
    headers: {
      "content-type": "application/x-www-form-urlencoded",
      "x-twilio-signature": twilioWebhookSignature(token, probe.url, form),
    },
    body: form.toString(),
  });
}

function harness(rows: StaffAlertRecord[], env: Record<string, string | undefined> = baseEnv) {
  const alerts = createMemoryCustomerEmailAlerts(rows.map((row) => ({ ...row, recipient_phones: [...row.recipient_phones] })));
  const replies = createMemoryStaffAlertReplyLog();
  const sendReply = vi.fn<StaffSmsReplyDeps["sendReply"]>(async () => ({ ok: true, id: "email-1" }));
  const logJob = vi.fn(async () => undefined);
  const deps: StaffSmsReplyDeps = {
    now: () => new Date(NOW),
    env,
    alerts,
    replies,
    sendReply,
    logJob,
    dryRun: false,
    skipSignature: false,
  };
  return { alerts, replies, sendReply, logJob, deps };
}

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("805 staff SMS signature", () => {
  const fields = { From: MIKE, Body: "Thursday works. Code: K7Q2", MessageSid: "SM1" };

  it("accepts a signature from the 805 auth token", async () => {
    const { deps, sendReply } = harness([sampleAlert()]);
    const response = await handle805StaffSmsInbound(signedRequest(fields), deps);
    expect(response.httpStatus).toBe(200);
    expect(response.text).toBe("Sent to Ada Lovelace");
    expect(sendReply).toHaveBeenCalledTimes(1);
  });

  it("rejects a missing or shared-account signature and does not send", async () => {
    const { deps, sendReply } = harness([sampleAlert()]);
    const missing = await handle805StaffSmsInbound(new NextRequest(WEBHOOK, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams(fields).toString(),
    }), deps);
    expect(missing.httpStatus).toBe(403);
    const shared = await handle805StaffSmsInbound(signedRequest(fields, "shared-token"), deps);
    expect(shared.httpStatus).toBe(403);
    expect(shared.text).toBe("Invalid Twilio signature.");
    const voice = await handle805StaffSmsInbound(signedRequest(fields, "voice-token"), deps);
    expect(voice.httpStatus).toBe(403);
    expect(sendReply).not.toHaveBeenCalled();
  });

  it("does not accept the generic Twilio token when 805 credentials are missing", async () => {
    const { deps, sendReply } = harness([sampleAlert()], {
      ...baseEnv,
      TWILIO_805_ACCOUNT_SID: "",
      TWILIO_805_AUTH_TOKEN: "",
      TWILIO_805_MESSAGING_SERVICE_SID: "",
      TWILIO_805_FROM_PHONE: "",
      VOICE_805_STAFF_SMS_ACCOUNT_SID: "",
      VOICE_805_STAFF_SMS_AUTH_TOKEN: "",
      VOICE_805_STAFF_SMS_MESSAGING_SERVICE_SID: "",
      VOICE_805_STAFF_SMS_FROM: "",
    });
    const response = await handle805StaffSmsInbound(signedRequest(fields, "shared-token"), deps);
    expect(response.httpStatus).toBe(503);
    expect(sendReply).not.toHaveBeenCalled();
  });

  it("validates against the pinned inbound URL", async () => {
    const pinned = "https://www.805shutters.com/api/twilio/805-staff-sms/inbound/";
    const { deps, sendReply } = harness([sampleAlert()], { ...baseEnv, TWILIO_805_STAFF_SMS_INBOUND_URL: pinned });
    const probe = new NextRequest("https://internal.example/api/twilio/805-staff-sms/inbound/", { method: "POST" });
    const form = new URLSearchParams(fields);
    const accepted = new NextRequest(probe.url, {
      method: "POST",
      headers: {
        "content-type": "application/x-www-form-urlencoded",
        "x-twilio-signature": twilioWebhookSignature(TOKEN, pinned, form),
      },
      body: form.toString(),
    });
    expect((await handle805StaffSmsInbound(accepted, deps)).httpStatus).toBe(200);
    const rejected = new NextRequest(probe.url, {
      method: "POST",
      headers: {
        "content-type": "application/x-www-form-urlencoded",
        "x-twilio-signature": twilioWebhookSignature(TOKEN, probe.url, form),
      },
      body: form.toString(),
    });
    expect((await handle805StaffSmsInbound(rejected, deps)).httpStatus).toBe(403);
    expect(sendReply).toHaveBeenCalledTimes(1);
  });

  it("rejects a bad signature on the route before any reply is built", async () => {
    vi.stubEnv("TWILIO_805_ACCOUNT_SID", ACCOUNT);
    vi.stubEnv("TWILIO_805_AUTH_TOKEN", TOKEN);
    vi.stubEnv("TWILIO_805_MESSAGING_SERVICE_SID", SERVICE);
    vi.stubEnv("TWILIO_805_FROM_PHONE", FROM);
    const response = await inboundPost(new NextRequest(WEBHOOK, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded", "x-twilio-signature": "nope" },
      body: new URLSearchParams(fields).toString(),
    }));
    expect(response.status).toBe(403);
    expect(await response.text()).toBe("Invalid Twilio signature.");
  });
});

describe("805 staff SMS allowlist and opt-out", () => {
  it("returns empty TwiML for any other sender and sends nothing", async () => {
    const { deps, sendReply, logJob } = harness([sampleAlert()]);
    const response = await handle805StaffSmsInbound(signedRequest({
      From: STRANGER,
      Body: "Thursday works. Code: K7Q2",
      MessageSid: "SM-stranger",
    }), deps);
    expect(response.httpStatus).toBe(200);
    expect(response.text).toBe("");
    expect(await inboundHttpResponse(response).text()).toBe("<?xml version=\"1.0\" encoding=\"UTF-8\"?><Response></Response>");
    expect(sendReply).not.toHaveBeenCalled();
    expect(logJob).not.toHaveBeenCalled();
  });

  it.each(["STOP", "STOPALL", "UNSUBSCRIBE", "CANCEL", "END", "QUIT", "REVOKE", "OPTOUT", "START", "YES", "UNSTOP", "HELP", "INFO", "Stop.", "STOP ALL", "opt out"])(
    "does not treat %s as a reply",
    async (body) => {
      const { deps, sendReply, alerts } = harness([sampleAlert()]);
      const response = await handle805StaffSmsInbound(signedRequest({ From: MIKE, Body: body, MessageSid: `SM-${body}` }), deps);
      expect(response.text).toBe("");
      expect(response.httpStatus).toBe(200);
      expect(sendReply).not.toHaveBeenCalled();
      expect(alerts.rows[0]?.answered_at).toBeNull();
      expect(isTwilioAdvancedOptOut(body)).toBe(true);
    },
  );

  it("still answers a normal sentence that merely contains yes or help", async () => {
    const { deps, sendReply } = harness([sampleAlert()]);
    const response = await handle805StaffSmsInbound(signedRequest({
      From: JESSICA,
      Body: "Yes, Thursday works. Help is on the way.",
      MessageSid: "SM-sentence",
    }), deps);
    expect(response.text).toBe("Sent to Ada Lovelace");
    expect(sendReply.mock.calls[0]?.[0].text.startsWith("Yes, Thursday works. Help is on the way.")).toBe(true);
  });
});

describe("805 staff SMS reply matching", () => {
  it("uses the reply code even when a newer open alert exists, and only if it was sent to that person", async () => {
    const older = sampleAlert({ id: "older", reply_code: "K7Q2", sent_at: "2026-01-14T18:00:00.000Z", customer: "Ada Lovelace", from_address: "ada@example.com" });
    const newer = sampleAlert({
      id: "newer",
      reply_code: "M8R3",
      sent_at: "2026-01-18T18:00:00.000Z",
      customer: "Grace Hopper",
      from_address: "grace@example.com",
      email_message_id: "<customer-2@mail.example>",
      job_number: "805-200",
    });
    const { deps, sendReply } = harness([older, newer]);
    const coded = await handle805StaffSmsInbound(signedRequest({
      From: MIKE,
      Body: "We can measure Thursday. Code: K7Q2",
      MessageSid: "SM-code",
    }), deps);
    expect(coded.text).toBe("Sent to Ada Lovelace");
    expect(sendReply.mock.calls[0]?.[0].to).toBe("ada@example.com");

    const jessicaOnly = sampleAlert({ id: "jess", reply_code: "P4N8", recipient_phones: [JESSICA], from_address: "bea@example.com", customer: "Bea" });
    const mikeOpen = sampleAlert({ id: "mike-open", reply_code: "Q5T6", recipient_phones: [MIKE], from_address: "cam@example.com", customer: "Cam" });
    const limited = harness([jessicaOnly, mikeOpen]);
    const missed = await handle805StaffSmsInbound(signedRequest({
      From: MIKE,
      Body: "Thursday. Code: P4N8",
      MessageSid: "SM-miss",
    }), limited.deps);
    expect(missed.text).toBe("No open customer email matched. Include the code from the text.");
    expect(limited.sendReply).not.toHaveBeenCalled();
  });

  it("uses the latest open alert for that sender inside seven days", async () => {
    const older = sampleAlert({ id: "older", sent_at: "2026-01-15T18:00:00.000Z", customer: "Ada Lovelace", from_address: "ada@example.com", reply_code: "K7Q2" });
    const latest = sampleAlert({
      id: "latest",
      sent_at: "2026-01-19T18:00:00.000Z",
      customer: "Grace Hopper",
      from_address: "grace@example.com",
      email_message_id: "<customer-2@mail.example>",
      reply_code: "M8R3",
    });
    const stale = sampleAlert({
      id: "stale",
      sent_at: "2026-01-01T18:00:00.000Z",
      customer: "Old Customer",
      from_address: "old@example.com",
      reply_code: "B2C4",
      recipient_phones: [MIKE],
    });
    const { deps, sendReply } = harness([older, latest, stale]);
    const response = await handle805StaffSmsInbound(signedRequest({
      From: MIKE,
      Body: "Thursday afternoon works.",
      MessageSid: "SM-latest",
    }), deps);
    expect(response.text).toBe("Sent to Grace Hopper");
    expect(sendReply.mock.calls[0]?.[0].to).toBe("grace@example.com");
  });

  it("skips an answered alert and an alert outside the window", async () => {
    const answered = sampleAlert({
      id: "answered",
      sent_at: "2026-01-19T18:00:00.000Z",
      answered_at: "2026-01-19T19:00:00.000Z",
      customer: "Grace Hopper",
      from_address: "grace@example.com",
      reply_code: "M8R3",
    });
    const open = sampleAlert({ id: "open", sent_at: "2026-01-16T18:00:00.000Z", customer: "Ada Lovelace" });
    const { deps, sendReply } = harness([answered, open]);
    const response = await handle805StaffSmsInbound(signedRequest({
      From: JESSICA,
      Body: "See you Thursday.",
      MessageSid: "SM-open",
    }), deps);
    expect(response.text).toBe("Sent to Ada Lovelace");
    expect(sendReply.mock.calls[0]?.[0].to).toBe("ada@example.com");

    const onlyStale = harness([sampleAlert({ sent_at: "2026-01-01T18:00:00.000Z" })]);
    const none = await handle805StaffSmsInbound(signedRequest({
      From: MIKE,
      Body: "Thursday.",
      MessageSid: "SM-none",
    }), onlyStale.deps);
    expect(none.text).toBe("No open customer email matched. Include the code from the text.");
    expect(none.email).toBeNull();
    expect(onlyStale.sendReply).not.toHaveBeenCalled();
  });

  it("asks for words when the text is only a code", async () => {
    const { deps, sendReply, alerts } = harness([sampleAlert()]);
    const response = await handle805StaffSmsInbound(signedRequest({
      From: MIKE,
      Body: "Code: K7Q2",
      MessageSid: "SM-only-code",
    }), deps);
    expect(response.text).toBe("Add your answer before the code.");
    expect(sendReply).not.toHaveBeenCalled();
    expect(alerts.rows[0]?.answered_at).toBeNull();
  });
});

describe("customer reply email", () => {
  it("threads the reply, picks the staff signature, and leaves the customer address out of the staff text", async () => {
    const { deps, sendReply, logJob, alerts } = harness([sampleAlert({ customer: "Ada Lovelace <ada@example.com>" })]);
    const mike = await handle805StaffSmsInbound(signedRequest({
      From: MIKE,
      Body: "We can measure Thursday. Code: K7Q2",
      MessageSid: "SM-mike",
    }), deps);
    expect(mike.text).toBe("Sent to Ada Lovelace");
    expect(mike.text.toLowerCase()).not.toContain("ada@example.com");
    expect(await inboundHttpResponse(mike).text()).not.toContain("ada@example.com");
    const email = sendReply.mock.calls[0]?.[0];
    expect(email).toMatchObject({
      from: "805 Shutters <805@805shutters.com>",
      to: "ada@example.com",
      replyTo: "805@805shutters.com",
      subject: "Re: Shutter color",
      threadId: "thread-1",
      headers: {
        "In-Reply-To": "<customer-1@mail.example>",
        References: "<customer-1@mail.example>",
      },
    });
    expect(email?.text).toBe("We can measure Thursday.\n\nMike\n805 Shutters\n805@805shutters.com\n805shutters.com");
    expect(email?.text).not.toContain("Jessica");
    expect(email?.text.toLowerCase()).not.toContain("ada@example.com");
    expect(email?.html).toContain("Mike");
    expect(email?.html).not.toContain("Jessica<br>");
    expect(logJob).toHaveBeenCalledWith(expect.objectContaining({
      replier: "Mike",
      jobNumber: "805-100",
      reply: "We can measure Thursday.",
      providerMessageId: "email-1",
    }));
    expect(alerts.rows[0]?.answered_at).toBe(NOW);
    expect(alerts.rows[0]?.answered_by).toBe(MIKE);

    const jessica = harness([sampleAlert({ email_subject: "Re: Shutter color", id: "alert-j" })]);
    await handle805StaffSmsInbound(signedRequest({
      From: JESSICA,
      Body: "I can come Friday.",
      MessageSid: "SM-jessica",
    }), jessica.deps);
    const jessicaEmail = jessica.sendReply.mock.calls[0]?.[0];
    expect(jessicaEmail?.subject).toBe("Re: Shutter color");
    expect(jessicaEmail?.text).toBe("I can come Friday.\n\nJessica\n805 Shutters\n805@805shutters.com\n805shutters.com");
    expect(jessicaEmail?.text).not.toContain("\nMike\n");
  });

  it("is idempotent on the Twilio MessageSid", async () => {
    const { deps, sendReply, logJob } = harness([sampleAlert()]);
    const fields = { From: MIKE, Body: "Thursday works.", MessageSid: "SM-once" };
    const first = await handle805StaffSmsInbound(signedRequest(fields), deps);
    const second = await handle805StaffSmsInbound(signedRequest(fields), deps);
    expect(first.text).toBe("Sent to Ada Lovelace");
    expect(second.text).toBe("Sent to Ada Lovelace");
    expect(sendReply).toHaveBeenCalledTimes(1);
    expect(logJob).toHaveBeenCalledTimes(1);

    const failed = harness([sampleAlert({ id: "alert-fail" })]);
    failed.sendReply.mockResolvedValueOnce({ ok: false, error: "That reply could not be sent." });
    const failFields = { From: MIKE, Body: "Thursday works.", MessageSid: "SM-fail" };
    const failure = await handle805StaffSmsInbound(signedRequest(failFields), failed.deps);
    const retry = await handle805StaffSmsInbound(signedRequest(failFields), failed.deps);
    expect(failure.text).toBe("That reply could not be sent.");
    expect(retry.text).toBe("That reply could not be sent.");
    expect(failed.sendReply).toHaveBeenCalledTimes(1);
    expect(failed.logJob).not.toHaveBeenCalled();
  });

  it("does not send again while the same message is still pending", async () => {
    const { deps, sendReply, replies } = harness([sampleAlert()]);
    await replies.claim({ twilioMessageSid: "SM-pending", fromPhone: MIKE, replyText: "Thursday", alertId: "alert-1" });
    const response = await handle805StaffSmsInbound(signedRequest({
      From: MIKE,
      Body: "Thursday works.",
      MessageSid: "SM-pending",
    }), deps);
    expect(response.text).toBe("That reply is already being sent.");
    expect(sendReply).not.toHaveBeenCalled();
  });

  it("dry_run builds the email and does not send, log, or mark the alert", async () => {
    const { deps, sendReply, logJob, alerts } = harness([sampleAlert()]);
    deps.dryRun = true;
    deps.sendReply = vi.fn(async () => {
      throw new Error("dry run sent");
    });
    deps.logJob = vi.fn(async () => {
      throw new Error("dry run wrote");
    });
    const fields = { From: JESSICA, Body: "Friday works. Code: K7Q2", MessageSid: "SM-dry", DryRun: "true" };
    const response = await handle805StaffSmsInbound(signedRequest(fields), deps);
    expect(response.dryRun).toBe(true);
    expect(response.sent).toBe(false);
    expect(response.email?.headers["In-Reply-To"]).toBe("<customer-1@mail.example>");
    expect(response.email?.threadId).toBe("thread-1");
    expect(response.email?.text.endsWith("Jessica\n805 Shutters\n805@805shutters.com\n805shutters.com")).toBe(true);
    expect(response.jobActivity?.action).toBe("customer_email.sms_reply");
    expect(alerts.rows[0]?.answered_at).toBeNull();
    expect(sendReply).not.toHaveBeenCalled();
    expect(logJob).not.toHaveBeenCalled();
  });

  it("ignores a dry_run form field on a live reply", async () => {
    const { deps, sendReply } = harness([sampleAlert()]);
    const response = await handle805StaffSmsInbound(signedRequest({
      From: MIKE,
      Body: "Thursday works.",
      MessageSid: "SM-live",
      DryRun: "true",
    }), deps);
    expect(response.sent).toBe(true);
    expect(response.dryRun).toBe(false);
    expect(sendReply).toHaveBeenCalledTimes(1);
  });

  it("posts the threaded reply through Resend", async () => {
    vi.stubEnv("RESEND_API_KEY", "test-key");
    vi.stubEnv("RESEND_FROM", "");
    const fetchMock = vi.fn(async (_url: string, init: { body?: string; headers?: Record<string, string> }) => new Response(JSON.stringify({ id: "email-9" }), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    const email = buildCustomerReplyEmail({
      to: "ada@example.com",
      subject: "Shutter color",
      replyText: "Thursday works.",
      replier: "Mike",
      messageId: "<customer-1@mail.example>",
      threadId: "thread-1",
    });
    const sent = await sendCustomerReplyViaResend(email, "SM-resend");
    expect(sent).toEqual({ ok: true, id: "email-9" });
    const payload = JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body)) as Record<string, unknown>;
    expect(payload.from).toBe("805 Shutters <805@805shutters.com>");
    expect(payload.to).toEqual(["ada@example.com"]);
    expect(payload.reply_to).toBe("805@805shutters.com");
    expect(payload.subject).toBe("Re: Shutter color");
    expect(payload.headers).toEqual({
      "In-Reply-To": "<customer-1@mail.example>",
      References: "<customer-1@mail.example>",
    });
    expect(payload).not.toHaveProperty("threadId");
    expect(String(payload.text)).not.toContain("ada@example.com");
    expect(fetchMock.mock.calls[0]?.[1]?.headers?.["Idempotency-Key"]).toBe("805-staff-sms-reply/SM-resend");
    expect(String(fetchMock.mock.calls[0]?.[0])).toBe("https://api.resend.com/emails");
  });
});

describe("job activity and the protected dry-run route", () => {
  it("logs the reply on the quote's job", async () => {
    const inserts: Array<{ table: string; row: Record<string, unknown> }> = [];
    const client = {
      from(table: string) {
        const query = {
          select() { return query; },
          eq() { return query; },
          limit() { return query; },
          maybeSingle: async () => ({ data: table === "crm_quotes" ? { job_id: "job-1" } : null, error: null }),
          insert: async (row: Record<string, unknown>) => {
            inserts.push({ table, row });
            return { error: null };
          },
        };
        return query;
      },
    };
    await logStaffReplyOnJob(client as unknown as SupabaseClient, {
      customer: "Ada Lovelace",
      jobNumber: "805-100",
      reply: "Thursday works.",
      replier: "Jessica",
      providerMessageId: "email-1",
      alertId: "alert-1",
      messageSid: "SM1",
    });
    expect(inserts).toEqual([{
      table: "crm_activity_events",
      row: expect.objectContaining({
        actor_email: "jessica@805shutters.com",
        entity_type: "job",
        entity_id: "job-1",
        action: "customer_email.sms_reply",
        after_data: expect.objectContaining({ replied_by: "Jessica", job_number: "805-100", reply: "Thursday works." }),
      }),
    }]);
    expect(JSON.stringify(inserts)).not.toContain("ada@example.com");

    const salesInserts: Array<{ table: string; row: Record<string, unknown> }> = [];
    const salesClient = {
      from(table: string) {
        const query = {
          select() { return query; },
          eq() { return query; },
          limit() { return query; },
          maybeSingle: async () => ({
            data: table === "sales_quotes" ? { created_job_id: "job-sales" } : null,
            error: null,
          }),
          insert: async (row: Record<string, unknown>) => {
            salesInserts.push({ table, row });
            return { error: null };
          },
        };
        return query;
      },
    };
    await logStaffReplyOnJob(salesClient as unknown as SupabaseClient, {
      customer: "Ada Lovelace",
      jobNumber: "805-200",
      reply: "Friday works.",
      replier: "Mike",
      providerMessageId: "email-2",
      alertId: "alert-2",
      messageSid: "SM2",
    });
    expect(salesInserts[0]?.row).toMatchObject({ entity_type: "job", entity_id: "job-sales", actor_email: "mike@805shutters.com" });
  });

  it("guards the dry-run route with CRON_SECRET and returns the email without sending", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    vi.stubEnv("CRON_SECRET", "");
    const missing = await dryRunPost(new NextRequest("https://www.805shutters.com/api/crm/staff-alert/customer-email-sms-test/", {
      method: "POST",
      body: JSON.stringify({ from: MIKE, body: "Thursday", message_sid: "SM-test" }),
    }));
    expect(missing.status).toBe(503);
    vi.stubEnv("CRON_SECRET", "cron-secret");
    vi.stubEnv("MIKE_805_SALES_SMS_NUMBER", MIKE);
    vi.stubEnv("JESSICA_805_SALES_SMS_NUMBER", JESSICA);
    const rejected = await dryRunPost(new NextRequest("https://www.805shutters.com/api/crm/staff-alert/customer-email-sms-test/", {
      method: "POST",
      headers: { authorization: "Bearer wrong" },
      body: JSON.stringify({ from: MIKE, body: "Thursday" }),
    }));
    expect(rejected.status).toBe(401);
    const response = await dryRunPost(new NextRequest("https://www.805shutters.com/api/crm/staff-alert/customer-email-sms-test/", {
      method: "POST",
      headers: { authorization: "Bearer cron-secret", "content-type": "application/json" },
      body: JSON.stringify({
        dry_run: false,
        from: MIKE,
        body: "Thursday works. Code: K7Q2",
        message_sid: "SM-test",
        alert: {
          customer: "Ada Lovelace",
          job_number: "805-100",
          reply_code: "K7Q2",
          from_address: "ada@example.com",
          email_message_id: "<customer-1@mail.example>",
          email_thread_id: "thread-1",
          summary: "The color is wrong",
          email_subject: "Shutter color",
          recipient_phones: [MIKE, JESSICA],
        },
      }),
    }));
    expect(response.status).toBe(200);
    const payload = await response.json();
    expect(payload.dry_run).toBe(true);
    expect(payload.sent).toBe(false);
    expect(payload.email).toMatchObject({
      from: "805 Shutters <805@805shutters.com>",
      to: "ada@example.com",
      subject: "Re: Shutter color",
      headers: { "In-Reply-To": "<customer-1@mail.example>", References: "<customer-1@mail.example>" },
      thread_id: "thread-1",
    });
    expect(payload.twiml).toContain("Sent to Ada Lovelace");
    expect(payload.twiml).not.toContain("ada@example.com");
    expect(payload.email.text).toContain("Mike\n805 Shutters");
    expect(payload.job_activity.action).toBe("customer_email.sms_reply");
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("staff reply source boundaries", () => {
  it("does not use the shared Twilio account, sendSms, or the owner-alert number", () => {
    const files = [
      "src/lib/crm/staff-email-sms-reply.ts",
      "src/app/api/twilio/805-staff-sms/inbound/route.ts",
      "src/app/api/crm/staff-alert/customer-email-sms-test/route.ts",
    ];
    for (const file of files) {
      const source = readFileSync(file, "utf8");
      expect(source).not.toContain("+18057931853");
      expect(source).not.toContain("sendSms");
      expect(source).not.toMatch(/process\.env\.TWILIO_(ACCOUNT_SID|AUTH_TOKEN|FROM_PHONE|MESSAGING_SERVICE_SID)\b/);
    }
    const replyLog = createMemoryStaffAlertReplyLog();
    expect(replyLog).toBeTruthy();
  });
});
