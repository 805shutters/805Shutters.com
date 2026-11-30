import { NextRequest, NextResponse } from "next/server";
import { loadSalesQuoteContractDocument, asSalesQuoteReadClient } from "@/lib/crm/sales-quote-contract-document";
import { renderSalesQuoteContractPdf, salesQuotePdfFilename } from "@/lib/crm/sales-quote-contract-pdf";
import {
  SALES_QUOTE_PDF_HEADERS,
  authorizeSalesQuotePdf,
  isSalesQuoteId,
  salesQuotePdfDenied,
} from "@/lib/crm/sales-quote-pdf-auth";
import { quoterServiceGuard } from "@/lib/crm/quoter-service-auth";
import { getSupabaseServiceClient } from "@/lib/supabase-server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 120;

const methodNotAllowed = () => salesQuotePdfDenied(405, { Allow: "GET" });

export function POST() { return methodNotAllowed(); }
export function PUT() { return methodNotAllowed(); }
export function PATCH() { return methodNotAllowed(); }
export function DELETE() { return methodNotAllowed(); }
export function HEAD() { return methodNotAllowed(); }
export function OPTIONS() { return methodNotAllowed(); }

export async function GET(request: NextRequest, context: { params: Promise<{ id: string }> }) {
  // Quote Builder bearer tokens stay on the quote front door.
  const quoterDenied = quoterServiceGuard(request);
  if (quoterDenied) return quoterDenied;
  const denied = authorizeSalesQuotePdf(request);
  if (denied) return denied;
  const { id } = await context.params;
  if (!isSalesQuoteId(id)) return salesQuotePdfDenied(400);
  const supabase = getSupabaseServiceClient();
  if (!supabase) return salesQuotePdfDenied(503);
  try {
    const quote = await loadSalesQuoteContractDocument(asSalesQuoteReadClient(supabase), id);
    if (!quote) return salesQuotePdfDenied(404);
    const pdf = await renderSalesQuoteContractPdf(quote);
    return new NextResponse(new Uint8Array(pdf), {
      headers: {
        ...SALES_QUOTE_PDF_HEADERS,
        "Content-Type": "application/pdf",
        "Content-Disposition": `inline; filename="${salesQuotePdfFilename(quote)}"`,
      },
    });
  } catch {
    return salesQuotePdfDenied(503);
  }
}
