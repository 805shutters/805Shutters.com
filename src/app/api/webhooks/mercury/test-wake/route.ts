import { timingSafeEqual } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import {
  buildMercuryBankerTestWake,
  MERCURY_BANKER_TEST_TOKEN_ENV,
  MercuryBankerWakeError,
  postMercuryBankerWake,
} from "@/lib/finance/mercury-banker-wake";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function presentedBearer(authorization: string | null): string {
  const header = authorization ?? "";
  if (!/^Bearer\s+/i.test(header)) return "";
  return header.replace(/^Bearer\s+/i, "");
}

/** Constant-time compare. A length mismatch is a miss and does not throw. */
function bearerMatches(authorization: string | null, secret: string): boolean {
  const expected = Buffer.from(secret);
  const actual = Buffer.from(presentedBearer(authorization));
  if (expected.length === 0 || expected.length !== actual.length) return false;
  return timingSafeEqual(expected, actual);
}

/**
 * POST /api/webhooks/mercury/test-wake/
 * Sends one fixed banker wake. Writes no CRM rows and sends no texts.
 */
export async function POST(request: NextRequest) {
  const token = process.env[MERCURY_BANKER_TEST_TOKEN_ENV]?.trim() || "";
  if (!token) return NextResponse.json({ skipped: "unconfigured" }, { status: 503 });
  if (!bearerMatches(request.headers.get("authorization"), token)) {
    return NextResponse.json({ message: "Unauthorized" }, { status: 401 });
  }
  try {
    const result = await postMercuryBankerWake(buildMercuryBankerTestWake());
    if (result.skipped) return NextResponse.json({ skipped: "unconfigured" }, { status: 503 });
    return NextResponse.json({ test: true, status: result.status }, { status: result.status });
  } catch (error) {
    console.error("Mercury banker wake test failed.");
    const status = error instanceof MercuryBankerWakeError ? error.status : null;
    if (typeof status === "number") return NextResponse.json({ test: true, status }, { status });
    return NextResponse.json({ test: true, message: "Mercury banker wake test failed" }, { status: 502 });
  }
}
