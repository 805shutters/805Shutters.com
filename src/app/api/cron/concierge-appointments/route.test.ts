import { readFileSync } from "node:fs";
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
const { insert, rpc } = vi.hoisted(() => ({ insert: vi.fn(), rpc: vi.fn() }));
vi.mock("@/lib/supabase-server", () => ({ getSupabaseServiceClient: () => ({ from: () => ({ insert }), rpc }) }));
import { GET } from "./route";
describe("concierge appointment cron", () => {
  beforeEach(() => {
    vi.unstubAllEnvs(); vi.clearAllMocks();
    vi.stubEnv("CRON_SECRET", "cron-secret");
    insert.mockResolvedValue({ error: null });
    rpc.mockResolvedValue({ data: 2, error: null });
  });
  it("rejects an unauthorized invocation without accessing the outbox", async () => {
    expect((await GET(new NextRequest("https://www.805shutters.com/api/cron/concierge-appointments/"))).status).toBe(401);
    expect(rpc).not.toHaveBeenCalled();
  });
  it("records blocked rows and a failed health run without texting, even if texts are enabled", async () => {
    vi.stubEnv("CONCIERGE_MANAGER_WEBHOOK_URL", ""); vi.stubEnv("CONCIERGE_MANAGER_WEBHOOK_SECRET", "");
    vi.stubEnv("STAFF_TEXT_ALERTS_ENABLED", "true");
    const fetchImpl = vi.spyOn(globalThis, "fetch");
    const response = await GET(new NextRequest("https://www.805shutters.com/api/cron/concierge-appointments/", { headers: { authorization: "Bearer cron-secret" } }));
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({ skipped: "unconfigured", blocked: 2, sent: 0 });
    expect(insert.mock.calls.map(([row]) => row.action)).toEqual(["concierge-appointments.running", "concierge-appointments.failed"]);
    expect(fetchImpl).not.toHaveBeenCalled(); fetchImpl.mockRestore();
    const config = JSON.parse(readFileSync("vercel.json", "utf8"));
    expect(config.crons.filter((entry: { path: string }) => entry.path.includes("concierge-appointments"))).toEqual([{ path: "/api/cron/concierge-appointments/", schedule: "*/2 * * * *" }]);
  });
});
