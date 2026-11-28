import { NextRequest, NextResponse } from "next/server";
import { CrmAuthError, crmAuthErrorResponse, requireQuoteFrontDoorActor } from "@/lib/crm/auth";
import { saveQuoteFrontDoorDraft } from "@/lib/crm/quote-front-door";
import { quoteFrontDoorStore, type QuoteFrontDoorDb } from "@/lib/crm/quote-front-door-server";
import {
  parseQuoteBuildV1,
  quoteBuildShadeShippingError,
  quoteBuildTotals,
  writeQuoteBuildShipping,
  type QuoteBuildDb,
} from "@/lib/crm/quote-build-v1";
import { customerField, readFrontDoorBody, specField, textField } from "../body";

export const runtime = "nodejs";

export async function POST(request: NextRequest) {
  try {
    const { supabase, email, userId } = await requireQuoteFrontDoorActor(request);
    const body = await readFrontDoorBody(request);
    const quoteBuild = parseQuoteBuildV1(body);
    const manufacturer = textField(body.manufacturer);
    const category = textField(body.category);
    const shadeShipping = quoteBuildShadeShippingError(quoteBuild, { manufacturer, category });
    if (shadeShipping) throw new CrmAuthError(400, shadeShipping);
    const result = await saveQuoteFrontDoorDraft(
      quoteFrontDoorStore(supabase as unknown as QuoteFrontDoorDb),
      {
        manufacturer,
        category,
        spec: specField(body.spec),
        customer: customerField(body.customer),
        idempotencyKey: textField(body.idempotencyKey),
        shipping: quoteBuild.shipping,
      },
      { email, userId },
    );
    if (result.saved && quoteBuild.shipping) {
      if (!userId) throw new CrmAuthError(401, "A signed-in staff actor is required.");
      await writeQuoteBuildShipping(supabase as unknown as QuoteBuildDb, {
        quoteId: result.quote.id,
        actorId: userId,
        shipping: quoteBuild.shipping,
      });
      const totals = quoteBuildTotals(quoteBuild, result.quote.id);
      const status = 200;
      return NextResponse.json({
        ...result,
        quoteBuild: { schema: "quote-build-v1", ...totals },
      }, { status, headers: { "Cache-Control": "private, no-store" } });
    }
    const status = result.saved ? 200 : result.reason === "customer_name_required" ? 400 : 409;
    return NextResponse.json(result, { status, headers: { "Cache-Control": "private, no-store" } });
  } catch (error) {
    return crmAuthErrorResponse(error);
  }
}
