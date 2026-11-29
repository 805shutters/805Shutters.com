import type { SupabaseClient } from "@supabase/supabase-js";
import { lookupConciergeAgent } from "./concierge-manager";
import { signConciergeBody, type ConciergeEnv } from "./concierge-appointment-webhook";

export const CONCIERGE_PROJECT = "evuxqsaucmvgyuvjpqlo";
export type BackfillCandidate = { customer_key: string; customer_name: string; event_id: string; job_id: string | null; source_type: string };
export type BackfillPlan = BackfillCandidate & { state: "existing" | "missing" | "unverified"; agentId: string | null };

export function assert805BackfillTarget(url: string) {
  if (new URL(url).origin !== `https://${CONCIERGE_PROJECT}.supabase.co`) throw new Error("Backfill requires the 805 Supabase project.");
}

/** All candidates are read before any --apply writes. No database or HTTP writes in dry-run. */
export async function planConciergeBackfill(client: SupabaseClient, env: ConciergeEnv, fetchImpl: typeof fetch = fetch): Promise<BackfillPlan[]> {
  const candidates: BackfillCandidate[] = [];
  for (let start = 0; ; start += 500) {
    const { data, error } = await client.rpc("crm_concierge_backfill_candidates").order("customer_key").range(start, start + 499);
    if (error) throw new Error("Concierge backfill inventory unavailable; apply the migration first.");
    candidates.push(...(data || []));
    if (!data || data.length < 500) break;
  }
  const plan: BackfillPlan[] = [];
  for (const candidate of candidates) {
    let state: BackfillPlan["state"] = "unverified";
    let agentId: string | null = null;
    if (env.CONCIERGE_MANAGER_WEBHOOK_URL?.trim() && env.CONCIERGE_MANAGER_WEBHOOK_SECRET?.trim()) {
      try {
        agentId = await lookupConciergeAgent(candidate, env.CONCIERGE_MANAGER_WEBHOOK_URL.trim(),
          signConciergeBody("", env.CONCIERGE_MANAGER_WEBHOOK_SECRET.trim(), candidate.event_id), fetchImpl);
        state = agentId ? "existing" : "missing";
      } catch { /* Never print provider text, URLs or credentials. Unverified blocks --apply. */ }
    }
    plan.push({ ...candidate, state, agentId });
  }
  return plan;
}

export async function applyConciergeBackfill(client: SupabaseClient, plan: BackfillPlan[], apply = false) {
  if (!apply) return { written: 0, existing: plan.filter(row => row.state === "existing").length, dryRun: true };
  if (plan.some(row => row.state === "unverified")) throw new Error("Cannot apply: manager lookup is unverified. No changes made.");
  let written = 0;
  let existing = 0;
  for (const row of plan) {
    const result = row.state === "existing"
      ? await client.rpc("crm_concierge_register_existing", { p_customer_key: row.customer_key, p_agent_id: row.agentId })
      : await client.rpc("crm_concierge_backfill_enqueue", { p_event_id: row.event_id });
    if (result.error) throw new Error("Backfill write failed; repeat safely after resolving the database error.");
    if (result.data === true) row.state === "existing" ? existing++ : written++;
  }
  return { written, existing, dryRun: false };
}
