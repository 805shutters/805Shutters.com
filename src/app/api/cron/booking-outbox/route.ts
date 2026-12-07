import { bearerSecretMatches } from "@/lib/crm/bearer-secret";
import { NextRequest, NextResponse } from "next/server";
import { getSupabaseServiceClient } from "@/lib/supabase-server";
import { processBookingOutbox } from "@/lib/booking/delivery";
import { reconcileAppointmentSmsDeliveries } from "@/lib/crm/appointment-sms-delivery";
export const runtime = "nodejs";
export async function GET(request: NextRequest) {
  if (
    !process.env.CRON_SECRET ||
    !bearerSecretMatches(request.headers.get("authorization"), process.env.CRON_SECRET)
  )
    return NextResponse.json({ message: "Unauthorized" }, { status: 401 });
  const supabase = getSupabaseServiceClient();
  if (!supabase)
    return NextResponse.json({ message: "Unavailable" }, { status: 503 });
  const booking = await processBookingOutbox(supabase);
  const confirmations = await reconcileAppointmentSmsDeliveries(supabase).catch(() => {
    console.warn("Appointment confirmation delivery reconciliation failed");
    return { unavailable: true };
  });
  return NextResponse.json({ ...booking, confirmations });
}
