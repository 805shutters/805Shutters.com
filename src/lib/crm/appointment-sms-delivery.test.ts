import { describe, expect, it, vi } from "vitest";
import { readAppointmentSmsDelivery, reconcileAppointmentSmsDeliveries } from "./appointment-sms-delivery";
import type { SupabaseClient } from "@supabase/supabase-js";

const sid = `MM${"a".repeat(32)}`;
const env = { TWILIO_ACCOUNT_SID: `AC${"b".repeat(32)}`, TWILIO_AUTH_TOKEN: "test-token" };

describe("appointment confirmation delivery", () => {
  it.each(["queued", "sent", "delivered", "undelivered", "failed"])("distinguishes %s from delivery without resending", async status => {
    const fetcher = vi.fn().mockResolvedValue(Response.json({ sid, status, error_code: status === "undelivered" ? 30003 : null }));
    const result = await readAppointmentSmsDelivery(sid, env, fetcher);
    expect(result.delivered).toBe(status === "delivered");
    expect(result.deliveryFinal).toBe(["delivered", "undelivered", "failed"].includes(status));
    expect(fetcher).toHaveBeenCalledOnce();
    const [url, options] = fetcher.mock.calls[0];
    expect(url).toContain(`/Messages/${sid}.json`);
    expect(options.method).toBeUndefined();
    expect(options.body).toBeUndefined();
  });

  it("rejects a mismatched message and invalid IDs", async () => {
    const fetcher = vi.fn().mockResolvedValue(Response.json({ sid: `SM${"c".repeat(32)}`, status: "delivered" }));
    await expect(readAppointmentSmsDelivery(sid, env, fetcher)).rejects.toThrow("could not be verified");
    fetcher.mockClear();
    await expect(readAppointmentSmsDelivery("../other", env, fetcher)).rejects.toThrow("unavailable");
    expect(fetcher).not.toHaveBeenCalled();
  });

  it.each([false, true])("records receipt or lookup failure without overwriting unrelated metadata (failure=%s)", async failure => {
    const metadata = { jobId: "job", assignedSalespersonSms: { sent: false }, customerConfirmation: { sid, sent: true, providerStatus: "queued" } };
    const row = { id: "activity", metadata };
    const updates: unknown[] = [];
    const filters: unknown[] = [];
    const query: Record<string, unknown> = {};
    for (const key of ["select", "gte", "not", "or", "order"]) query[key] = vi.fn(() => query);
    query.eq = vi.fn((...args) => { filters.push(args); return query; });
    query.limit = vi.fn(async () => ({ data: [row], error: null }));
    query.update = vi.fn(value => { updates.push(value); return query; });
    const db = { from: vi.fn(() => query) } as unknown as SupabaseClient;
    const lookup = failure ? vi.fn().mockRejectedValue(new Error("private provider details")) : vi.fn().mockResolvedValue({ providerStatus: "delivered", delivered: true, deliveryFinal: true, deliveryErrorCode: null });
    const result = await reconcileAppointmentSmsDeliveries(db, lookup, new Date("2026-11-29T21:00:00Z"));
    expect(lookup).toHaveBeenCalledWith(sid);
    expect(updates).toHaveLength(1);
    expect(updates[0]).toMatchObject({ metadata: { jobId: "job", assignedSalespersonSms: { sent: false }, customerConfirmation: { sid, sent: true, providerStatus: failure ? "queued" : "delivered" } } });
    expect(filters).toContainEqual(["metadata", JSON.stringify(metadata)]);
    expect(JSON.stringify(updates)).not.toContain("private provider details");
    expect(result.delivered).toBe(failure ? 0 : 1);
  });
});
