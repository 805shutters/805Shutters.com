import { bearerSecretMatches } from "@/lib/crm/bearer-secret";
import { NextRequest, NextResponse } from "next/server";
import { processConciergeAppointmentWebhooks, supabaseConciergeStore } from "@/lib/crm/concierge-appointment-webhook";
import { getSupabaseServiceClient } from "@/lib/supabase-server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

export async function GET(request: NextRequest) {
  if (
    !process.env.CRON_SECRET ||
    !bearerSecretMatches(request.headers.get("authorization"), process.env.CRON_SECRET)
  ) {
    return NextResponse.json({ message: "Unauthorized" }, { status: 401 });
  }
  const supabase = getSupabaseServiceClient();
  if (!supabase) return NextResponse.json({ message: "Unavailable" }, { status: 503 });
  try {
    return NextResponse.json(await processConciergeAppointmentWebhooks({
      store: supabaseConciergeStore(supabase),
    }));
  } catch {
    console.error("[concierge] appointment webhook worker failed");
    return NextResponse.json({ message: "Concierge appointment webhook worker failed" }, { status: 500 });
  }
}
