import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { NextResponse } from "next/server";

/** Server-side secret for the read-only sales quote contract PDF.
 * Mike sets CRM_BOT_PDF_TOKEN in the Vercel project. This module never creates one.
 * An empty value fails closed. The presented header is never read from the query string.
 */
export const CRM_BOT_PDF_TOKEN_ENV = "CRM_BOT_PDF_TOKEN";

export const CRM_BOT_PDF_HEADER = "x-805-bot-token";

export const SALES_QUOTE_PDF_PROOF_HEADER = "x-805-contract-proof";

export const SALES_QUOTE_PDF_EXPIRES_HEADER = "x-805-contract-expires";

const SALES_QUOTE_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export const SALES_QUOTE_PDF_HEADERS = {
  "Cache-Control": "no-store",
  "X-Robots-Tag": "noindex",
} as const;

type Env = Record<string, string | undefined>;

type HeaderSource = {
  headers: { get(name: string): string | null };
};

function digest(value: string) {
  return createHash("sha256").update(value, "utf8").digest();
}

export function isSalesQuoteId(value: string) {
  return SALES_QUOTE_ID.test(value);
}

export function crmBotPdfTokenConfigured(env: Env = process.env) {
  return Boolean(env[CRM_BOT_PDF_TOKEN_ENV]?.trim());
}

/** Hash both sides so the compare stays fixed-length, then timingSafeEqual. */
export function crmBotPdfTokenMatches(presented: string | null, env: Env = process.env) {
  const expected = env[CRM_BOT_PDF_TOKEN_ENV]?.trim() ?? "";
  const header = presented?.trim() ?? "";
  if (!expected || !header) return false;
  const actual = digest(header);
  const wanted = digest(expected);
  return actual.length === wanted.length && timingSafeEqual(actual, wanted);
}

export function salesQuotePdfDenied(status: number, extra?: Record<string, string>) {
  return new NextResponse(null, { status, headers: { ...SALES_QUOTE_PDF_HEADERS, ...extra } });
}

/** 503 when the secret is unset. 401 for a missing or wrong header. Null when the header matches. */
export function authorizeSalesQuotePdf(request: HeaderSource, env: Env = process.env) {
  if (!crmBotPdfTokenConfigured(env)) return salesQuotePdfDenied(503);
  if (!crmBotPdfTokenMatches(request.headers.get(CRM_BOT_PDF_HEADER), env)) return salesQuotePdfDenied(401);
  return null;
}

export function salesQuoteContractCopyPath(id: string) {
  return `/quote/sales-contract-copy/${encodeURIComponent(id)}/`;
}

export function salesQuotePdfRenderProof(id: string, expires: number, secret: string) {
  return createHmac("sha256", secret).update(`sales-quote-pdf-v1:${id}:${expires}`).digest("hex");
}

/** Short-lived proof for the internal print page. Fails closed when the secret is empty. */
export function verifySalesQuotePdfRenderProof(input: {
  id: string;
  expires: number;
  proof: string;
  secret: string;
  now?: number;
}) {
  const secret = input.secret.trim();
  const now = input.now ?? Date.now();
  if (!isSalesQuoteId(input.id) || !secret || !/^[a-f0-9]{64}$/.test(input.proof)) return false;
  if (!Number.isFinite(input.expires) || input.expires < now || input.expires > now + 300_000) return false;
  const expected = salesQuotePdfRenderProof(input.id, input.expires, secret);
  return timingSafeEqual(Buffer.from(input.proof, "hex"), Buffer.from(expected, "hex"));
}
