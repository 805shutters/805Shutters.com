import { NextRequest, NextResponse } from "next/server";
import { crmAuthErrorResponse, CrmAuthError, requireCrmUser } from "@/lib/crm/auth";
import { assertMikePaymentAdmin, loadCrmDashboardData } from "@/lib/crm/backend";
import { loadCompleteCrmTable, collectCrmPages } from "@/lib/crm/pagination";
import { ownerDistributionReadiness, type DistributionPolicy, type ProcessorPayment } from "@/lib/crm/owner-distribution";

export const runtime = "nodejs";
export const maxDuration = 120;
// Recompute from current records on each read: no dependence on a missed email,
// webhook delivery, prior snapshot, or a money-moving bot to know readiness.
export async function GET(request: NextRequest) {
  try {
    const { supabase, email, user } = await requireCrmUser(request);
    assertMikePaymentAdmin({ email, userId: user.id });
    const [dashboard, bank, wakes, settings] = await Promise.all([
      loadCrmDashboardData(supabase),
      loadCompleteCrmTable(supabase, "crm_mercury_transactions", "posted_at", "id,amount,status,counterparty_name,note,posted_at"),
      supabase.from("crm_mercury_events").select("id,received_at,processed_at,wake_status,wake_http_status,wake_attempted_at")
        .order("received_at", { ascending: false }).limit(100),
      supabase.from("crm_settings").select("key,value,updated_at").like("key", "owner_distribution_%"),
    ]);
    if (bank.error || wakes.error || settings.error || dashboard.sourceHealth?.some(s => s.state !== "complete"))
      throw new CrmAuthError(503, "Distribution evidence is incomplete. Readiness is unavailable until the source loads successfully.");
    const policyValues = Object.fromEntries((settings.data || []).map(s => [s.key, Number(s.value)]));
    const policy: DistributionPolicy | null = policyValues.owner_distribution_policy_confirmed === 1 ? {
      payoffPercent: policyValues.owner_distribution_payoff_percent,
      marketingPercent: policyValues.owner_distribution_marketing_percent,
      taxPercent: policyValues.owner_distribution_tax_percent,
      reference: `Owner-confirmed CRM settings, ${settings.data?.map(s => s.updated_at).sort().at(-1)}`,
    } : null;
    const processors: ProcessorPayment[] = [];
    for (const provider of ["stripe", "square"] as const) {
      const ids = [...new Set(dashboard.bookkeepingRows.flatMap(row => row.payments)
        .filter(p => p.external_source === provider && p.external_id)
        .map(p => provider === "stripe" ? p.external_id!.split(":").at(-1)! : p.external_id!))];
      for (let start = 0; start < ids.length; start += 100) {
        const result = await collectCrmPages(async (from, to) => {
          let query = supabase.from(`crm_${provider}_objects`).select("id,amount_cents,fee_cents,status,details")
            .eq("kind", "payment").in("id", ids.slice(start, start + 100));
          query = provider === "stripe" ? query.eq("livemode", true) : query.eq("environment", "production");
          return await query.order("id").range(from, to);
        });
        if (result.error) throw new CrmAuthError(503, "Processor payment evidence is unavailable.");
        processors.push(...(result.data || []).map(p => ({ ...p, provider }) as ProcessorPayment));
      }
    }
    const rows = dashboard.bookkeepingRows.filter(row => row.total > 0).map(row => ownerDistributionReadiness(
      row, dashboard.jobs.find(j => j.id === row.jobId)?.mts_install_link || null, processors, policy));
    // A duplicate canonical scope must never inflate readiness.
    const keys = new Set<string>();
    for (const row of rows) {
      if (keys.has(row.key)) throw new CrmAuthError(409, "Duplicate job scope needs reconciliation before distribution readiness can be shown.");
      keys.add(row.key);
    }
    return NextResponse.json({ asOf: new Date().toISOString(), policy, rows,
      bankEvidence: bank.data, wakeEvidence: wakes.data, transferEnabled: false,
      coverage: "805 linked installation evidence; missing MTS completions must still be reconciled against MTS service reports." },
    { headers: { "Cache-Control": "private, no-store" } });
  } catch (error) { return crmAuthErrorResponse(error); }
}
