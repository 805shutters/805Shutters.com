import { headers } from "next/headers";
import { notFound } from "next/navigation";
import { CustomerContractDocument } from "@/app/quote/[token]/CustomerContractDocument";
import { customerContractTerms } from "@/lib/crm/customer-contract-terms";
import { asSalesQuoteReadClient, loadSalesQuoteContractDocument } from "@/lib/crm/sales-quote-contract-document";
import {
  CRM_BOT_PDF_TOKEN_ENV,
  SALES_QUOTE_PDF_EXPIRES_HEADER,
  SALES_QUOTE_PDF_PROOF_HEADER,
  isSalesQuoteId,
  verifySalesQuotePdfRenderProof,
} from "@/lib/crm/sales-quote-pdf-auth";
import { privatePageMetadata } from "@/lib/private-page-metadata";
import { getSupabaseServiceClient } from "@/lib/supabase-server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const metadata = privatePageMetadata("Sales quote contract | 805 Shutters");

// Internal print surface for GET /api/crm/sales-quotes/[id]/pdf/.
// The proof is a short-lived header, not a shareable customer URL.
export default async function SalesQuoteContractCopy({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const requestHeaders = await headers();
  if (!isSalesQuoteId(id) || !verifySalesQuotePdfRenderProof({
    id,
    expires: Number(requestHeaders.get(SALES_QUOTE_PDF_EXPIRES_HEADER)),
    proof: requestHeaders.get(SALES_QUOTE_PDF_PROOF_HEADER) || "",
    secret: process.env[CRM_BOT_PDF_TOKEN_ENV] || "",
  })) notFound();
  const supabase = getSupabaseServiceClient();
  if (!supabase) notFound();
  let quote;
  try {
    quote = await loadSalesQuoteContractDocument(asSalesQuoteReadClient(supabase), id);
  } catch {
    notFound();
  }
  if (!quote) notFound();
  return (
    <div data-sales-quote-id={id}>
      <CustomerContractDocument
        quote={quote}
        embedded
        previewOnly
        contractTerms={customerContractTerms(quote.hasOnyxShutters, quote.paymentSchedule)}
        previewLabel="Internal preview"
      />
    </div>
  );
}
