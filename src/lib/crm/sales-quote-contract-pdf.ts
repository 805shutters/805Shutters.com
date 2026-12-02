import type { PublicQuote } from "@/lib/crm/public-quote";
import {
  CRM_BOT_PDF_TOKEN_ENV,
  SALES_QUOTE_PDF_EXPIRES_HEADER,
  SALES_QUOTE_PDF_PROOF_HEADER,
  isSalesQuoteId,
  salesQuoteContractCopyPath,
  salesQuotePdfRenderProof,
} from "@/lib/crm/sales-quote-pdf-auth";

/** Print the same Next.js customer contract used by /crm/quote/<id>/contract-preview
 * when that preview has a customer document, and by the signed-contract PDF.
 * Sales-quote ids fall through the preview to the staff editor; this printer
 * stays on CustomerContractDocument so staff controls and internal fields stay off the page.
 * The print URL is not a customer link: it 404s unless this function sets a short-lived header proof.
 */
export async function renderSalesQuoteContractPdf(quote: PublicQuote): Promise<Buffer> {
  const secret = process.env[CRM_BOT_PDF_TOKEN_ENV]?.trim() ?? "";
  if (!secret || !isSalesQuoteId(quote.id)) throw new Error("Contract PDF authorization is unavailable.");
  const origin = process.env.NODE_ENV === "development" ? "http://127.0.0.1:3000" : "https://www.805shutters.com";
  const url = `${origin}${salesQuoteContractCopyPath(quote.id)}`;
  const expires = Date.now() + 240_000;
  const proof = salesQuotePdfRenderProof(quote.id, expires, secret);
  const { default: puppeteer } = await import("puppeteer-core");
  const { default: chromium } = await import("@sparticuz/chromium");
  const browser = await puppeteer.launch({
    ...(process.platform === "linux"
      ? { args: chromium.args, executablePath: await chromium.executablePath(), headless: "shell" as const }
      : { channel: "chrome" as const, headless: true }),
    defaultViewport: { width: 1280, height: 900 },
  });
  try {
    const page = await browser.newPage();
    page.setDefaultTimeout(30_000);
    await page.setRequestInterception(true);
    page.on("request", (request) => {
      const target = new URL(request.url());
      if (target.origin !== origin && target.protocol !== "data:") { void request.abort(); return; }
      if (request.isNavigationRequest() && request.frame() === page.mainFrame()) {
        if (request.url() !== url) { void request.abort(); return; }
        void request.continue({
          headers: {
            ...request.headers(),
            [SALES_QUOTE_PDF_EXPIRES_HEADER]: String(expires),
            [SALES_QUOTE_PDF_PROOF_HEADER]: proof,
          },
        });
        return;
      }
      if (request.method() === "GET") void request.continue();
      else void request.abort();
    });
    const response = await page.goto(url, { waitUntil: "networkidle0", timeout: 60_000 });
    if (!response?.ok()) throw new Error("The sales quote contract could not be loaded.");
    await page.waitForSelector(`[data-sales-quote-id="${quote.id}"] .customer-contract-print-root`);
    await page.emulateMediaType("print");
    await page.evaluate(async () => {
      await document.fonts.ready;
      const root = document.querySelector(".customer-contract-print-root");
      if (!root) throw new Error("Contract document is missing.");
      const images = Array.from(root.querySelectorAll("img"));
      for (const image of images) { image.loading = "eager"; await image.decode(); }
      if (!images.length || images.some((image) => !image.naturalWidth)) throw new Error("Contract illustrations failed to load.");
    });
    const bytes = await page.pdf({
      format: "Letter",
      printBackground: true,
      preferCSSPageSize: true,
      displayHeaderFooter: false,
      margin: { top: "0.35in", bottom: "0.35in", left: "0.35in", right: "0.35in" },
      timeout: 30_000,
    });
    if (!bytes.length || !Buffer.from(bytes.subarray(0, 5)).toString("utf8").startsWith("%PDF-")) {
      throw new Error("The sales quote contract PDF is incomplete.");
    }
    return Buffer.from(bytes);
  } finally {
    await browser.close();
  }
}

export function salesQuotePdfFilename(quote: Pick<PublicQuote, "id" | "quoteNumber">) {
  const label = (quote.quoteNumber || quote.id.slice(0, 8)).replace(/[^A-Za-z0-9._-]+/g, "-").replace(/-+/g, "-");
  return `805-quote-${label}.pdf`;
}
