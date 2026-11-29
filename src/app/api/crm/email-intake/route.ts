import { NextRequest } from "next/server";
import { handleEmailIntake } from "@/lib/crm/email-intake";
import { quoterServiceGuard } from "@/lib/crm/quoter-service-auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: NextRequest) {
  const quoterDenied = quoterServiceGuard(request);
  if (quoterDenied) return quoterDenied;
  return handleEmailIntake(request);
}
