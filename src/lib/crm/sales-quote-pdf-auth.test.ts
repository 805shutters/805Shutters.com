import { describe, expect, it } from "vitest";
import { NextResponse } from "next/server";
import {
  CRM_BOT_PDF_HEADER,
  authorizeSalesQuotePdf,
  crmBotPdfTokenMatches,
  salesQuotePdfRenderProof,
  verifySalesQuotePdfRenderProof,
} from "./sales-quote-pdf-auth";

const SECRET = "bot-pdf-secret";
const QUOTE_ID = "142b0224-917d-4add-8eb1-d4dd9b57b839";

function request(header?: string) {
  return { headers: { get: (name: string) => (name.toLowerCase() === CRM_BOT_PDF_HEADER && header !== undefined ? header : null) } };
}

function denied(response: NextResponse | null) {
  if (!response) throw new Error("expected the PDF route to deny the request");
  return response;
}

describe("sales quote PDF token", () => {
  it("fails closed when the env var is unset or blank", () => {
    expect(denied(authorizeSalesQuotePdf(request(SECRET), {})).status).toBe(503);
    expect(denied(authorizeSalesQuotePdf(request(SECRET), { CRM_BOT_PDF_TOKEN: "   " })).status).toBe(503);
    expect(crmBotPdfTokenMatches(SECRET, {})).toBe(false);
    expect(crmBotPdfTokenMatches(SECRET, { CRM_BOT_PDF_TOKEN: "" })).toBe(false);
  });

  it("rejects a missing or wrong token and accepts the configured token", () => {
    const env = { CRM_BOT_PDF_TOKEN: SECRET };
    expect(denied(authorizeSalesQuotePdf(request(), env)).status).toBe(401);
    expect(denied(authorizeSalesQuotePdf(request("wrong-token"), env)).status).toBe(401);
    expect(authorizeSalesQuotePdf(request(`${SECRET} `), env)).toBeNull();
    expect(crmBotPdfTokenMatches("wrong-token", env)).toBe(false);
    expect(crmBotPdfTokenMatches(SECRET, env)).toBe(true);
  });

  it("returns an empty body for 401 and 503", async () => {
    const missing = denied(authorizeSalesQuotePdf(request(), { CRM_BOT_PDF_TOKEN: SECRET }));
    const unset = denied(authorizeSalesQuotePdf(request(SECRET), {}));
    expect(await missing.text()).toBe("");
    expect(await unset.text()).toBe("");
    expect(missing.headers.get("cache-control")).toBe("no-store");
    expect(unset.headers.get("x-robots-tag")).toBe("noindex");
  });

  it("binds the print proof to one quote id and a short expiry", () => {
    const expires = 1_700_000_000_000;
    const proof = salesQuotePdfRenderProof(QUOTE_ID, expires, SECRET);
    expect(verifySalesQuotePdfRenderProof({ id: QUOTE_ID, expires, proof, secret: SECRET, now: expires - 1_000 })).toBe(true);
    expect(verifySalesQuotePdfRenderProof({ id: QUOTE_ID, expires, proof, secret: "", now: expires - 1_000 })).toBe(false);
    const flipped = `${proof.slice(0, -1)}${proof.endsWith("0") ? "1" : "0"}`;
    expect(verifySalesQuotePdfRenderProof({ id: QUOTE_ID, expires, proof: flipped, secret: SECRET, now: expires - 1_000 })).toBe(false);
    expect(verifySalesQuotePdfRenderProof({ id: "11111111-1111-4111-8111-111111111111", expires, proof, secret: SECRET, now: expires - 1_000 })).toBe(false);
    expect(verifySalesQuotePdfRenderProof({ id: QUOTE_ID, expires, proof, secret: SECRET, now: expires + 1 })).toBe(false);
  });
});
