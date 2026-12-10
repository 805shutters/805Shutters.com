import { beforeEach, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
const mocks = vi.hoisted(() => ({ auth: vi.fn(), admin: vi.fn(), dashboard: vi.fn() }));
vi.mock("@/lib/crm/auth", async importOriginal => ({ ...await importOriginal<object>(), requireCrmUser: mocks.auth }));
vi.mock("@/lib/crm/backend", () => ({ assertMikePaymentAdmin: mocks.admin, loadCrmDashboardData: mocks.dashboard }));
import { CrmAuthError } from "@/lib/crm/auth";
import { GET } from "./route";
beforeEach(() => { vi.clearAllMocks(); });
it("rejects an unauthenticated request before reading financial evidence", async () => {
  mocks.auth.mockRejectedValue(new CrmAuthError(401, "CRM session is required."));
  expect((await GET(new NextRequest("https://example.test/api/crm/owner-distributions"))).status).toBe(401);
  expect(mocks.dashboard).not.toHaveBeenCalled();
});
it("restricts the bank and owner evidence to Mike", async () => {
  mocks.auth.mockResolvedValue({ email: "staff@example.test", user: { id: "staff" }, supabase: {} });
  mocks.admin.mockImplementation(() => { throw new CrmAuthError(403, "Only Mike can review."); });
  expect((await GET(new NextRequest("https://example.test/api/crm/owner-distributions"))).status).toBe(403);
  expect(mocks.dashboard).not.toHaveBeenCalled();
});
