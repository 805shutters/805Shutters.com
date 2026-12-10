import { NextRequest } from "next/server";
import { handleBotPayLink } from "@/lib/crm/bot-pay-link";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

export async function POST(request: NextRequest) {
  return handleBotPayLink(request);
}
