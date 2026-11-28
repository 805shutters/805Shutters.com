import { NextRequest } from "next/server";
import { handleStaffEscalations } from "@/lib/crm/staff-escalations";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

export async function GET(request: NextRequest) {
  return handleStaffEscalations(request);
}
