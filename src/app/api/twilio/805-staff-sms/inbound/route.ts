import { NextRequest } from "next/server";
import { quoterServiceGuard } from "@/lib/crm/quoter-service-auth";
import { defaultStaffSmsReplyDeps, handle805StaffSmsInbound, inboundHttpResponse } from "@/lib/crm/staff-email-sms-reply";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: NextRequest) {
  const quoterDenied = quoterServiceGuard(request);
  if (quoterDenied) return quoterDenied;
  const result = await handle805StaffSmsInbound(request, defaultStaffSmsReplyDeps());
  return inboundHttpResponse(result);
}
