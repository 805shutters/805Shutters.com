import { NextRequest } from "next/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/supabase-server", () => ({
  getSupabaseServiceClient: () => null,
}));

import { POST } from "./route";

describe("POST /api/bot/pay-link", () => {
  it("returns 401 for a missing key and sets no CORS header", async () => {
    const response = await POST(new NextRequest("https://www.805shutters.com/api/bot/pay-link", { method: "POST" }));
    expect(response.status).toBe(401);
    expect(await response.json()).toEqual({ ok: false, error: "bad_key" });
    expect(response.headers.get("access-control-allow-origin")).toBeNull();
    expect(response.headers.get("cache-control")).toBe("private, no-store");
  });

  it("returns 401 for a well-formed key when no service client is available", async () => {
    const response = await POST(new NextRequest("https://www.805shutters.com/api/bot/pay-link", {
      method: "POST",
      headers: {
        authorization: `Bearer ${"ab".repeat(32)}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        job_number: "805-493",
        requested_by: "sms",
        request_id: "33333333-3333-4333-8333-333333333333",
        dry_run: true,
      }),
    }));
    expect(response.status).toBe(401);
    expect(await response.json()).toEqual({ ok: false, error: "bad_key" });
  });
});
