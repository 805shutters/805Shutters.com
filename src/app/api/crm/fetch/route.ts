import { NextRequest } from "next/server";
import { handleBotFetch } from "@/lib/crm/bot-single-writers";
import { quoterServiceGuard } from "@/lib/crm/quoter-service-auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  const quoterDenied = quoterServiceGuard(request);
  if (quoterDenied) return quoterDenied;
  return handleBotFetch(request);
}
