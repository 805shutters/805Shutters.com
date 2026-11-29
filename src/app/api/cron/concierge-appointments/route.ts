import { NextRequest, NextResponse } from "next/server";
import { processConciergeAppointmentWebhooks, supabaseConciergeStore } from "@/lib/crm/concierge-appointment-webhook";
import { observeIntegration } from "@/lib/crm/integration-health";
import { getSupabaseServiceClient } from "@/lib/supabase-server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

export async function GET(request: NextRequest) {
  if (
    !process.env.CRON_SECRET ||
    request.headers.get("authorization") !== `Bearer ${process.env.CRON_SECRET}`
  ) {
    return NextResponse.json({ message: "Unauthorized" }, { status: 401 });
  }
  const supabase = getSupabaseServiceClient();
  if (!supabase) return NextResponse.json({ message: "Unavailable" }, { status: 503 });
  try {
    const result = await observeIntegration(supabase, "concierge-appointments", () =>
      processConciergeAppointmentWebhooks({ store: supabaseConciergeStore(supabase) }),
      result => !result.skipped && result.failed === 0 && result.retried === 0 && result.leaseLost === 0,
      result => ({ claimed: result.claimed, sent: result.sent, retried: result.retried, failed: result.failed, blocked: result.blocked, leaseLost: result.leaseLost }),
    );
    console.info("[concierge] drain completed", result);
    return NextResponse.json(result, { status: result.skipped ? 503 : 200 });
  } catch {
    console.error("[concierge] appointment webhook worker failed");
    return NextResponse.json({ message: "Concierge appointment webhook worker failed" }, { status: 500 });
  }
}
