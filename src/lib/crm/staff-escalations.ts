import type { SupabaseClient } from "@supabase/supabase-js";
import { NextRequest, NextResponse } from "next/server";
import { getSupabaseServiceClient } from "@/lib/supabase-server";
import { bearerToken, defaultStaffAlertDeps, deliverHeldStaffAlerts, isPacificQuietHours, processStaffAlert, secretsMatch, type StaffAlertDeps } from "./staff-alert";
import type { EscalationFields, EscalationKind } from "./staff-escalation-message";

export type StaffEscalationCandidate = EscalationFields & {
  customer: string;
  job_number: string | null;
  event_type: EscalationKind;
};

export async function loadStaffEscalations(client: SupabaseClient | null): Promise<StaffEscalationCandidate[]> {
  if (!client) throw new Error("Staff escalation database is unavailable.");
  // PostgREST caps RPC results. Page deterministically instead of silently
  // dropping overdue jobs after the first 1,000 rows.
  const candidates: StaffEscalationCandidate[] = [];
  const pageSize = 500;
  for (let offset = 0; ; offset += pageSize) {
    const { data, error } = await client.rpc("crm_staff_escalation_candidates")
      .order("job_id").order("event_type").range(offset, offset + pageSize - 1);
    if (error) throw new Error("Staff escalation lookup failed.");
    const page = (data || []) as StaffEscalationCandidate[];
    candidates.push(...page);
    if (page.length < pageSize) return candidates;
  }
}

export async function handleStaffEscalations(
  request: NextRequest,
  deps: StaffAlertDeps = defaultStaffAlertDeps(),
  load: () => Promise<StaffEscalationCandidate[]> = () => loadStaffEscalations(getSupabaseServiceClient()),
) {
  const secret = deps.env.CRON_SECRET?.trim() || "";
  if (!secret) return NextResponse.json({ error: "Cron secret is not configured." }, { status: 503 });
  const provided = bearerToken(request.headers.get("authorization"));
  if (!provided || !secretsMatch(provided, secret)) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const deadline = Date.now() + 240_000;
  let candidates: StaffEscalationCandidate[];
  try {
    candidates = await load();
  } catch {
    return NextResponse.json({ error: "Staff escalation lookup failed." }, { status: 503 });
  }
  const counts = { sent: 0, held: 0, deduped: 0, failed: 0 };
  for (const candidate of candidates) {
    const response = await processStaffAlert({
      ...candidate, job_number: candidate.job_number || "805 job", from_bot: "escalations-cron",
    }, deps, { queueOnly: true });
    const body = await response.json() as { status?: string };
    if (!response.ok) counts.failed += 1;
    else if (body.status === "sent" || body.status === "held" || body.status === "deduped") counts[body.status] += 1;
    else counts.failed += 1;
  }
  // Queue every candidate before contacting Twilio. A slow provider cannot
  // leave later jobs unqueued. The existing leased worker also drains backlog.
  let delivered = 0;
  if (!isPacificQuietHours(deps.now())) {
    const delivery = await deliverHeldStaffAlerts(deps, deadline);
    const result = await delivery.json() as { delivered?: number; failed?: number };
    delivered = result.delivered || 0;
    counts.failed += result.failed || (delivery.ok ? 0 : 1);
  }
  return NextResponse.json({ delivered, status: counts.failed ? "failed" : "ok", checked: candidates.length, ...counts },
    { status: counts.failed ? 503 : 200 });
}
