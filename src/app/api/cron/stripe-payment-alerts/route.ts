import { bearerSecretMatches } from "@/lib/crm/bearer-secret";
import { NextRequest, NextResponse } from "next/server";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 120;
export async function GET(request: NextRequest) {
  if (!process.env.CRON_SECRET || !bearerSecretMatches(request.headers.get("authorization"), process.env.CRON_SECRET))
    return NextResponse.json({ message: "Unauthorized" }, { status: 401 });
  // Do not drain crm_stripe_alerts. A scan would text rows Mike has not released.
  return NextResponse.json({
    status: "event_driven",
    attempted: 0,
    message: "Owner payment texts send when that payment is recorded.",
  });
}
