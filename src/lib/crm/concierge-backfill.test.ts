import { expect, it, vi } from "vitest";
import { applyConciergeBackfill, assert805BackfillTarget, planConciergeBackfill, type BackfillPlan } from "./concierge-backfill";
const candidate = { customer_key: "805:kane", customer_name: "Kane", event_id: "event-kane", job_id: null, source_type: "backfill_appointment" };
const env = { CONCIERGE_MANAGER_WEBHOOK_URL: "https://manager.example/hook", CONCIERGE_MANAGER_WEBHOOK_SECRET: "test-secret" };
it("defaults to dry run, reads the manager and never writes or creates an agent", async () => {
  const rpc = vi.fn(() => ({ order: () => ({ range: async () => ({ data: [candidate], error: null }) }) }));
  const fetchImpl = vi.fn(async (_url: string | URL | Request, _init?: RequestInit) => Response.json({ customer_key: candidate.customer_key, lookup_complete: true, idempotency_supported: true, agent_id: "existing-kane" }));
  const plan = await planConciergeBackfill({rpc} as never, env, fetchImpl);
  expect(plan[0]).toMatchObject({state:"existing",agentId:"existing-kane"});
  expect(await applyConciergeBackfill({rpc} as never, plan)).toMatchObject({dryRun:true,written:0});
  expect(rpc).toHaveBeenCalledExactlyOnceWith("crm_concierge_backfill_candidates");
  expect(fetchImpl.mock.calls[0][1]).toMatchObject({method:"GET",redirect:"error"});
});
it("refuses apply before any write when a lookup is unverified", async () => {
  const rpc = vi.fn();
  const plan: BackfillPlan[] = [{...candidate,state:"missing",agentId:null},{...candidate,state:"unverified",agentId:null}];
  await expect(applyConciergeBackfill({rpc} as never,plan,true)).rejects.toThrow("No changes made");
  expect(rpc).not.toHaveBeenCalled();
});
it("applies only confirmed missing customers and registers verified fallback agents", async () => {
  const rpc = vi.fn().mockResolvedValue({data:true,error:null});
  await applyConciergeBackfill({rpc} as never,[{...candidate,state:"existing",agentId:"calendar-kane"},{...candidate,event_id:"event-mo",customer_key:"805:mo asim",state:"missing",agentId:null}],true);
  expect(rpc.mock.calls).toEqual([
    ["crm_concierge_register_existing",{p_customer_key:"805:kane",p_agent_id:"calendar-kane"}],
    ["crm_concierge_backfill_enqueue",{p_event_id:"event-mo"}],
  ]);
});
it("rejects every non-805 database target", () => {
  expect(()=>assert805BackfillTarget("https://evuxqsaucmvgyuvjpqlo.supabase.co")).not.toThrow();
  for(const url of ["https://other-project.supabase.co","http://evuxqsaucmvgyuvjpqlo.supabase.co","https://evuxqsaucmvgyuvjpqlo.supabase.co.attacker.test"]) expect(()=>assert805BackfillTarget(url)).toThrow();
});
