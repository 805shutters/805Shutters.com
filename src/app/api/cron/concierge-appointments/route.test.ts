import { readFileSync } from "node:fs";
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/supabase-server", () => ({
  getSupabaseServiceClient: vi.fn(() => ({ from: vi.fn(), rpc: vi.fn() })),
}));

import { GET } from "./route";

describe("concierge appointment cron", () => {
  beforeEach(() => {
    vi.unstubAllEnvs();
    vi.stubEnv("CRON_SECRET", "cron-secret");
  });

  it("rejects a missing cron secret", async () => {
    const response = await GET(new NextRequest("https://www.805shutters.com/api/cron/concierge-appointments/"));
    expect(response.status).toBe(401);
  });

  it("stays quiet when the concierge webhook is not configured", async () => {
    vi.stubEnv("CONCIERGE_MANAGER_WEBHOOK_URL", "");
    vi.stubEnv("CONCIERGE_MANAGER_WEBHOOK_SECRET", "");
    const response = await GET(new NextRequest("https://www.805shutters.com/api/cron/concierge-appointments/", {
      headers: { authorization: "Bearer cron-secret" },
    }));
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ skipped: "unconfigured", claimed: 0, sent: 0 });
    const config = JSON.parse(readFileSync("vercel.json", "utf8")) as { crons: { path: string; schedule: string }[] };
    expect(config.crons.filter((entry) => entry.path.includes("concierge-appointments"))).toEqual([
      { path: "/api/cron/concierge-appointments/", schedule: "*/2 * * * *" },
    ]);
  });
});
