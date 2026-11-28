import React from "react";
import { afterEach, expect, it, vi } from "vitest";
vi.mock("@/components/crm/CrmApp", () => ({ CrmApp: () => null }));
vi.mock("next/navigation", () => ({ notFound: () => { throw new Error("not-found"); } }));
import JobPage from "./page";

afterEach(() => vi.unstubAllGlobals());
it("opens the specific job and preserves its destination through sign-in", async () => {
  vi.stubGlobal("React", React);
  const id = "00000000-0000-4000-8000-000000000001";
  const page = await JobPage({ params: Promise.resolve({ id }) });
  expect(page.props).toMatchObject({ initialTab: "tracking", initialTrackingJobId: id, loginRedirectPath: `/crm/job/${id}/` });
});
it("does not accept arbitrary paths as job identifiers", async () => {
  await expect(JobPage({ params: Promise.resolve({ id: "https://example.test" }) })).rejects.toThrow("not-found");
});
