/** Receiver protocol shared by the worker and the read-only backfill planner. */
export type ConciergeIdentity = { customer_key: string; event_id: string; job_id: string | null; calendar_event_ids?: string[] };
/** Only fixed, credential-free diagnostics may be persisted in the outbox. */
export class ConciergeManagerError extends Error {}
export async function lookupConciergeAgent(
  identity: ConciergeIdentity,
  urlValue: string,
  headers: Record<string, string>,
  fetchImpl: typeof fetch = fetch,
): Promise<string | null> {
  const url = new URL(urlValue);
  if (url.protocol !== "https:" || url.username || url.password) throw new ConciergeManagerError("Concierge webhook must use HTTPS without URL credentials.");
  url.searchParams.set("operation", "lookup");
  url.searchParams.set("customer_key", identity.customer_key);
  url.searchParams.set("event_id", identity.event_id);
  if (identity.job_id) url.searchParams.set("job_id", identity.job_id);
  for (const id of identity.calendar_event_ids || []) url.searchParams.append("calendar_event_id", id);
  const response = await fetchImpl(url.toString(), { method: "GET", headers, redirect: "error", signal: AbortSignal.timeout(10_000) });
  if (!response.ok) throw new ConciergeManagerError(`Concierge lookup HTTP ${response.status}.`);
  const result = await response.json();
  if (result?.customer_key !== identity.customer_key || result.lookup_complete !== true || result.idempotency_supported !== true) {
    throw new ConciergeManagerError("Concierge manager reconciliation protocol is not supported.");
  }
  if (typeof result.agent_id === "string" && result.agent_id.trim()) return result.agent_id.trim();
  if (result.agent_id === null) return null;
  throw new ConciergeManagerError("Concierge lookup did not confirm agent absence.");
}
