import { beforeEach, expect, it, vi } from "vitest";
import { NextRequest, NextResponse } from "next/server";
const mocks = vi.hoisted(() => ({ auth: vi.fn(), load: vi.fn(), save: vi.fn() }));
vi.mock("@/lib/crm/auth", () => ({ requireCrmUser: mocks.auth, crmAuthErrorResponse: (error: { status?: number; message: string }) => NextResponse.json({ message: error.message }, { status: error.status || 500 }) }));
vi.mock("@/lib/crm/calendar-customer-edit", () => ({ loadCalendarCustomerEditor: mocks.load, saveCalendarCustomerEditor: mocks.save }));
import { GET, PATCH } from "./route";
beforeEach(() => { vi.clearAllMocks(); mocks.auth.mockResolvedValue({ supabase: "staff-db", user: { id: "staff-id" }, email: "staff@example.com" }); });
it("loads the selected appointment without caching private details", async () => {
  mocks.load.mockResolvedValue({ fields: { name: "Linda" }, revision: "revision" });
  const request = new NextRequest("http://localhost/api/crm/calendar/customer?event_id=selected");
  const response = await GET(request);
  expect(mocks.auth).toHaveBeenCalledWith(request);
  expect(mocks.load).toHaveBeenCalledWith("staff-db", "selected");
  expect(response.headers.get("cache-control")).toBe("private, no-store");
});
it("uses the authenticated actor when saving customer information", async () => {
  const payload = { event_id: "selected", fields: { name: "Linda" }, revision: "revision", actor: "forged" };
  mocks.save.mockResolvedValue({ event: { id: "selected" } });
  const request = new NextRequest("http://localhost/api/crm/calendar/customer", { method: "PATCH", body: JSON.stringify(payload) });
  expect((await PATCH(request)).status).toBe(200);
  expect(mocks.save).toHaveBeenCalledWith("staff-db", payload, { userId: "staff-id", email: "staff@example.com" });
});
it.each(["GET", "PATCH"])("does not %s customer records when authorization fails", async method => {
  mocks.auth.mockRejectedValue({ status: 403, message: "Not allowed" });
  const response = await (method === "GET" ? GET : PATCH)(new NextRequest("http://localhost/api/crm/calendar/customer", { method }));
  expect(response.status).toBe(403);
  expect(mocks.load).not.toHaveBeenCalled(); expect(mocks.save).not.toHaveBeenCalled();
});
