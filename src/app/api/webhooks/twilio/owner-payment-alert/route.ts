import { NextRequest, NextResponse } from "next/server";
import { MANUAL_OWNER_ALERT_CALLBACK } from "@/lib/crm/owner-payment-alert";
import { isValidTwilioWebhookSignature } from "@/lib/notify/twilio";
import { getSupabaseServiceClient } from "@/lib/supabase-server";

export const runtime = "nodejs";

export async function POST(request: NextRequest) {
  const form = new URLSearchParams(await request.text());
  const alert = request.nextUrl.searchParams.get("alert");
  const sid = form.get("MessageSid") || form.get("SmsSid") || "";
  if (!alert || !/^[0-9a-f-]{36}$/i.test(alert) || !/^SM[0-9a-f]{32}$/i.test(sid)) {
    return new NextResponse("Invalid alert", { status: 400 });
  }
  if (!isValidTwilioWebhookSignature({
    authToken: process.env.TWILIO_AUTH_TOKEN,
    webhookUrl: `${MANUAL_OWNER_ALERT_CALLBACK}?alert=${encodeURIComponent(alert)}`,
    form,
    providedSignature: request.headers.get("x-twilio-signature"),
  })) return new NextResponse("Invalid signature", { status: 401 });
  const db = getSupabaseServiceClient();
  if (!db) return new NextResponse("Unavailable", { status: 503 });
  const providerStatus = form.get("MessageStatus") || form.get("SmsStatus") || "";
  if (!["accepted", "queued", "sending", "sent", "delivered", "failed", "undelivered"].includes(providerStatus)) {
    return new NextResponse(null, { status: 204 });
  }
  const status = providerStatus === "delivered" ? "delivered" : providerStatus === "failed" || providerStatus === "undelivered" ? "failed" : "accepted";
  const saved = await db.from("crm_manual_payment_alerts").update({
    provider_sid: sid,
    provider_status: providerStatus,
    status,
    error: form.get("ErrorCode") || null,
    ...(providerStatus === "delivered" ? { delivered_at: new Date().toISOString() } : {}),
  }).eq("id", alert).in("status", ["sending", "accepted", "unknown"]).or(`provider_sid.is.null,provider_sid.eq.${sid}`);
  return new NextResponse(null, { status: saved.error ? 503 : 204 });
}
