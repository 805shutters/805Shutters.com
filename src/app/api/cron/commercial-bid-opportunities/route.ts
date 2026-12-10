import { bearerSecretMatches } from "@/lib/crm/bearer-secret";
import { NextRequest, NextResponse } from "next/server";
import { CrmAuthError, crmAuthErrorResponse } from "@/lib/crm/auth";
import { processCommercialBidOpportunityInbox } from "@/lib/crm/commercial-bid-opportunities";
import { COMMERCIAL_BID_PULLER_PAUSED, COMMERCIAL_BID_PAUSE_REASON } from "@/lib/crm/commercial-bid-pause";
import { getSupabaseServiceClient } from "@/lib/supabase-server";

export const runtime = "nodejs";

function requireCronAccess(request: NextRequest) {
  const secret = process.env.COMMERCIAL_BID_CRON_SECRET || process.env.CRON_SECRET;
  if (!secret) return;
  if (!bearerSecretMatches(request.headers.get("authorization"), secret)) {
    throw new CrmAuthError(401, "Commercial bid monitor is not authorized.");
  }
}

async function run(request: NextRequest) {
  if (COMMERCIAL_BID_PULLER_PAUSED) {
    return NextResponse.json({
      paused: true,
      reason: COMMERCIAL_BID_PAUSE_REASON
    });
  }

  try {
    requireCronAccess(request);
    const supabase = getSupabaseServiceClient();
    if (!supabase) throw new CrmAuthError(503, "Dedicated Supabase database is not configured.");
    return NextResponse.json(await processCommercialBidOpportunityInbox(supabase));
  } catch (error) {
    return crmAuthErrorResponse(error);
  }
}

export async function GET(request: NextRequest) {
  return run(request);
}

export async function POST(request: NextRequest) {
  return run(request);
}
