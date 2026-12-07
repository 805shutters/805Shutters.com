import { bearerSecretMatches } from "@/lib/crm/bearer-secret";
import { NextRequest, NextResponse } from "next/server";
import { buildConciergeTestPayload, postConciergeWebhook } from "@/lib/crm/concierge-appointment-webhook";
import { quoterServiceGuard } from "@/lib/crm/quoter-service-auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Signed test POST only. No calendar row, quote, or 805 quote ID is written. */
export async function POST(request: NextRequest) {
  const quoterDenied = quoterServiceGuard(request);
  if (quoterDenied) return quoterDenied;
  if (
    !process.env.CRON_SECRET ||
    !bearerSecretMatches(request.headers.get("authorization"), process.env.CRON_SECRET)
  ) {
    return NextResponse.json({ message: "Unauthorized" }, { status: 401 });
  }
  const payload = buildConciergeTestPayload();
  try {
    const result = await postConciergeWebhook({ payload });
    if (result.skipped) {
      return NextResponse.json({ test: true, skipped: "unconfigured" }, { status: 503 });
    }
    return NextResponse.json({ test: true, status: result.status }, { status: result.status });
  } catch {
    console.error("[concierge] appointment webhook test failed");
    return NextResponse.json({ test: true, message: "Concierge webhook test failed" }, { status: 502 });
  }
}
