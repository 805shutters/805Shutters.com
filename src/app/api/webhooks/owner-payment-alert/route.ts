import { NextRequest, NextResponse } from "next/server";
import { secretsMatch } from "@/lib/crm/staff-alert";
import { deliverManualOwnerPaymentAlert } from "@/lib/crm/owner-payment-alert";
import { deliverStripePaymentAlerts } from "@/lib/crm/stripe-payment-alerts";
import { getSupabaseServiceClient } from "@/lib/supabase-server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 30;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function POST(request: NextRequest) {
  const secret = process.env.OWNER_PAYMENT_ALERT_WEBHOOK_SECRET || "";
  const provided = request.headers.get("x-owner-alert-secret") || "";
  if (!secret || !provided || !secretsMatch(provided, secret)) {
    return NextResponse.json({ message: "Unauthorized" }, { status: 401 });
  }
  const db = getSupabaseServiceClient();
  if (!db) return NextResponse.json({ message: "Payment alert database unavailable" }, { status: 503 });
  let body: { kind?: unknown; alert_id?: unknown; payment_id?: unknown };
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ message: "Invalid JSON" }, { status: 400 });
  }
  try {
    if (body.kind === "stripe" && typeof body.alert_id === "string" && UUID.test(body.alert_id)) {
      const alert = await db.from("crm_stripe_alerts").select("id,payment_intent_id,status").eq("id", body.alert_id).maybeSingle();
      if (alert.error) return NextResponse.json({ message: "Payment alert needs review" }, { status: 503 });
      if (!alert.data || alert.data.status !== "queued" || typeof alert.data.payment_intent_id !== "string") {
        return NextResponse.json({ status: "already_handled", attempted: 0 });
      }
      const result = await deliverStripePaymentAlerts(db, undefined, { paymentIntentId: alert.data.payment_intent_id });
      return NextResponse.json(result);
    }
    if (body.kind === "manual" && typeof body.payment_id === "string" && UUID.test(body.payment_id)) {
      const result = await deliverManualOwnerPaymentAlert(db, body.payment_id);
      return NextResponse.json(result);
    }
  } catch {
    return NextResponse.json({ message: "Payment alert needs review" }, { status: 503 });
  }
  return NextResponse.json({ message: "Unsupported alert" }, { status: 400 });
}
