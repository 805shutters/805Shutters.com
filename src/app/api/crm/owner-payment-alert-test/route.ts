import { bearerSecretMatches } from "@/lib/crm/bearer-secret";
import { NextRequest, NextResponse } from "next/server";
import { OWNER_PAYMENT_ALERT_TEST_CONFIRM, OWNER_PAYMENT_ALERT_TO, sendOwnerPaymentAlertSmoke } from "@/lib/crm/owner-payment-alert";
import { quoterServiceGuard } from "@/lib/crm/quoter-service-auth";
import { getSupabaseServiceClient } from "@/lib/supabase-server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 30;

/**
 * One labeled TEST text to Mike only. No charge, no customer, no queued-alert drain.
 * Call once after the migration is applied. The same idempotency key does not send again.
 */
export async function POST(request: NextRequest) {
  const quoterDenied = quoterServiceGuard(request);
  if (quoterDenied) return quoterDenied;
  if (!process.env.CRON_SECRET || !bearerSecretMatches(request.headers.get("authorization"), process.env.CRON_SECRET)) {
    return NextResponse.json({ message: "Unauthorized" }, { status: 401 });
  }
  let body: { confirm?: unknown; idempotencyKey?: unknown };
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ message: "Invalid JSON" }, { status: 400 });
  }
  if (body.confirm !== OWNER_PAYMENT_ALERT_TEST_CONFIRM || typeof body.idempotencyKey !== "string") {
    return NextResponse.json({ message: "Confirmation required" }, { status: 400 });
  }
  const db = getSupabaseServiceClient();
  if (!db) return NextResponse.json({ message: "Payment alert database unavailable" }, { status: 503 });
  try {
    const result = await sendOwnerPaymentAlertSmoke(db, body.idempotencyKey);
    const status = result.status === "invalid_key" ? 400 : result.status === "unavailable" || result.status === "disabled" || result.status === "invalid_recipient" || result.status === "unconfigured" ? 503 : 200;
    return NextResponse.json({ ...result, to: OWNER_PAYMENT_ALERT_TO }, { status });
  } catch {
    return NextResponse.json({ message: "Owner payment test needs review" }, { status: 503 });
  }
}
