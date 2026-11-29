import { afterEach, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { readFileSync } from "node:fs";
import { handleStaffEscalations } from "./staff-escalations";
import { escalationText } from "./staff-escalation-message";
import { GET } from "@/app/api/cron/escalations/route";
import type { StaffAlertDeps, StaffAlertRecord, StaffAlertStore } from "./staff-alert";

const candidate = {
  job_id: "00000000-0000-4000-8000-000000000001", quote_id: "00000000-0000-4000-8000-000000000002",
  customer: "Ada", job_number: "805-100", event_type: "quote_not_sent_24h" as const, open_hours: 25,
};
function request(token?: string) {
  return new NextRequest("https://www.805shutters.com/api/cron/escalations/", { headers: token ? { authorization: `Bearer ${token}` } : {} });
}
function harness() {
  const enqueueEscalation = vi.fn(async (row) => ({ ...row, id: "alert-id", created_at: "2026-01-16T04:00:00Z", deliver_at: "2026-01-16T15:00:00Z" }) as StaffAlertRecord);
  const store = { enqueueEscalation, claimEscalation: vi.fn() } as unknown as StaffAlertStore;
  const deps: StaffAlertDeps = { env: { CRON_SECRET: "cron-test" }, now: () => new Date("2026-01-16T04:00:00Z"), store, send: vi.fn() };
  return { deps, enqueueEscalation };
}
afterEach(() => vi.unstubAllEnvs());
it("guards the real route and schedules an hourly trailing-slash URL", async () => {
  vi.stubEnv("CRON_SECRET", "");
  expect((await GET(request())).status).toBe(503);
  vi.stubEnv("CRON_SECRET", "cron-test");
  expect((await GET(request())).status).toBe(401);
  expect((await GET(request("wrong"))).status).toBe(401);
  const config = JSON.parse(readFileSync("vercel.json", "utf8")) as { crons: { path: string; schedule: string }[] };
  expect(config.crons).toEqual([
    { path: "/api/cron/escalations/", schedule: "0 * * * *" },
    { path: "/api/cron/signed-quote-sms/", schedule: "*/2 * * * *" },
    { path: "/api/cron/appointment-reminders/", schedule: "0 2,3 * * *" },
    { path: "/api/cron/order-cogs/", schedule: "*/10 * * * *" },
    { path: "/api/cron/google-contacts/", schedule: "*/5 * * * *" },
    { path: "/api/cron/indexnow", schedule: "45 18 * * 1" },
    { path: "/api/cron/booking-outbox/", schedule: "* * * * *" },
    { path: "/api/cron/concierge-appointments/", schedule: "*/2 * * * *" },
    { path: "/api/cron/installer-delivery/", schedule: "*/3 * * * *" },
    { path: "/api/cron/customer-signed-contract-email/", schedule: "*/3 * * * *" },
    { path: "/api/cron/in-house-payments/", schedule: "17 * * * *" },
    { path: "/api/cron/staff-alerts/", schedule: "0 14,15 * * *" },
  ]);
});
it("does not query CRM before authorization", async () => {
  const { deps } = harness();
  const load = vi.fn();
  expect((await handleStaffEscalations(request("wrong"), deps, load)).status).toBe(401);
  expect(load).not.toHaveBeenCalled();
});
it("queues both kinds through the staff-alert path without needing the bot token", async () => {
  const { deps, enqueueEscalation } = harness();
  const response = await handleStaffEscalations(request("cron-test"), deps, async () => [candidate, { ...candidate, event_type: "order_not_entered_24h" }]);
  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({ checked: 2, held: 2, delivered: 0, failed: 0 });
  expect(enqueueEscalation).toHaveBeenCalledTimes(2);
  expect(enqueueEscalation.mock.calls.map(([row]) => row.event_type)).toEqual(["quote_not_sent_24h", "order_not_entered_24h"]);
  expect(deps.send).not.toHaveBeenCalled();
});
it("reports database failure without disclosing its response", async () => {
  const { deps } = harness();
  const response = await handleStaffEscalations(request("cron-test"), deps, async () => { throw new Error("sensitive database details"); });
  expect(response.status).toBe(503);
  expect(await response.json()).toEqual({ error: "Staff escalation lookup failed." });
});
it("reports enqueue failure, so an unavailable migration cannot look like a successful cron", async () => {
  const { deps, enqueueEscalation } = harness();
  enqueueEscalation.mockRejectedValue(new Error("missing migration"));
  const response = await handleStaffEscalations(request("cron-test"), deps, async () => [candidate]);
  expect(response.status).toBe(503);
  expect(await response.json()).toMatchObject({ checked: 1, failed: 1 });
});

it("preserves alphanumeric 805 numbers and links jobs without a quote to tracking", () => {
  expect(escalationText({ ...candidate, job_number: "805-K7Q" })).toContain("| 805-K7Q |");
  const message = escalationText({ ...candidate, quote_id: null, job_number: "805-JOB-a8e21b4f" });
  expect(message).toContain("| 805-JOB-a8e21b4f |");
  expect(message).toContain(`https://www.805shutters.com/crm/job/${candidate.job_id}`);
});

it("does not treat a phone number as an 805 job label", () => {
  const message = escalationText({ ...candidate, job_number: "805-555-1234" });
  expect(message).not.toContain("805-555-1234");
});

it("keeps Unicode whitespace out of otherwise valid quote labels", () => {
  const message = escalationText({ ...candidate, job_number: "805-0\u2007574" });
  expect(message).toMatch(/^[\x00-\x7f]+$/);
  expect(message).not.toContain("805-0\u2007574");
});
