import { NextRequest, NextResponse } from "next/server";
import { crmAuthErrorResponse, requireCrmUser } from "@/lib/crm/auth";
import { loadCalendarCustomerEditor, saveCalendarCustomerEditor } from "@/lib/crm/calendar-customer-edit";

export const runtime = "nodejs";
export async function GET(request: NextRequest) {
  try {
    const { supabase } = await requireCrmUser(request);
    return NextResponse.json(await loadCalendarCustomerEditor(supabase, request.nextUrl.searchParams.get("event_id") || ""), { headers: { "Cache-Control": "private, no-store" } });
  } catch (error) { return crmAuthErrorResponse(error); }
}
export async function PATCH(request: NextRequest) {
  try {
    const { supabase, user, email } = await requireCrmUser(request);
    return NextResponse.json(await saveCalendarCustomerEditor(supabase, await request.json(), { userId: user.id, email }));
  } catch (error) { return crmAuthErrorResponse(error); }
}
