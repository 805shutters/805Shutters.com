import type { SupabaseClient } from "@supabase/supabase-js";

const TERMINAL = new Set(["delivered", "read", "undelivered", "failed", "canceled"]);
const STATUSES = new Set([...TERMINAL, "accepted", "scheduled", "queued", "sending", "sent"]);
const MESSAGE_SID = /^(SM|MM)[a-f0-9]{32}$/i;
type Env = Record<string, string | undefined>;
class DeliveryLookupError extends Error {}

/** Read only: acceptance is not delivery. Never sends or retries a message. */
export async function readAppointmentSmsDelivery(sid: string, env: Env = process.env, fetcher: typeof fetch = fetch) {
  const account = env.TWILIO_ACCOUNT_SID?.trim();
  const token = env.TWILIO_AUTH_TOKEN;
  if (!MESSAGE_SID.test(sid) || !account || !/^AC[a-f0-9]{32}$/i.test(account) || !token) {
    throw new DeliveryLookupError("Message delivery lookup is unavailable");
  }
  const response = await fetcher(`https://api.twilio.com/2010-04-01/Accounts/${account}/Messages/${sid}.json`, {
    headers: { Authorization: `Basic ${Buffer.from(`${account}:${token}`).toString("base64")}` },
    cache: "no-store",
    signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) throw new DeliveryLookupError(`Message delivery lookup returned HTTP ${response.status}`);
  const data = await response.json();
  if (data.sid !== sid || !STATUSES.has(data.status)) throw new DeliveryLookupError("Message delivery response could not be verified");
  return {
    providerStatus: data.status as string,
    deliveryFinal: TERMINAL.has(data.status),
    delivered: data.status === "delivered" || data.status === "read",
    deliveryErrorCode: typeof data.error_code === "number" ? data.error_code : null,
  };
}

type Activity = { id: string; metadata: Record<string, unknown> & { customerConfirmation: Record<string, unknown> } };

/** Reconcile recent manual appointment confirmations using their recorded message IDs. */
export async function reconcileAppointmentSmsDeliveries(
  db: SupabaseClient,
  lookup = readAppointmentSmsDelivery,
  now = new Date(),
) {
  const { data, error } = await db.from("crm_activity_events")
    .select("id,metadata")
    .eq("entity_type", "calendar_event").eq("action", "create")
    .gte("created_at", new Date(now.getTime() - 7 * 24 * 60 * 60_000).toISOString())
    .not("metadata->customerConfirmation->>sid", "is", null)
    .or("metadata->customerConfirmation->>deliveryFinal.is.null,metadata->customerConfirmation->>deliveryFinal.eq.false")
    .order("created_at", { ascending: true }).limit(50);
  if (error) throw new Error("Appointment confirmation history could not be loaded");
  const summary = { checked: 0, delivered: 0, failed: 0, pending: 0, lookupErrors: 0 };
  // Bound the time spent on provider requests; a failing provider cannot occupy the whole cron.
  const due = ((data || []) as Activity[]).filter(row => {
    const checkedAt = row.metadata.customerConfirmation.deliveryCheckedAt;
    return typeof checkedAt !== "string" || now.getTime() - Date.parse(checkedAt) >= 5 * 60_000;
  }).slice(0, 5);
  await Promise.all(due.map(async row => {
    const original = row.metadata.customerConfirmation;
    let update: Record<string, unknown>;
    try {
      const receipt = await lookup(String(original.sid));
      update = { ...receipt, deliveryLookupError: null };
      summary.checked++;
      if (receipt.delivered) summary.delivered++;
      else if (receipt.deliveryFinal) summary.failed++;
      else summary.pending++;
    } catch (error) {
      summary.lookupErrors++;
      update = { deliveryLookupError: error instanceof DeliveryLookupError ? error.message : "Provider delivery status is temporarily unavailable" };
    }
    const { error: saveError } = await db.from("crm_activity_events")
      .update({ metadata: { ...row.metadata, customerConfirmation: {
        ...original, ...update, deliveryCheckedAt: now.toISOString(),
      } } })
      .eq("id", row.id).eq("metadata", JSON.stringify(row.metadata));
    // Compare the original metadata so concurrent changes are never overwritten.
    if (saveError) throw new Error("Appointment delivery status could not be recorded");
  }));
  return summary;
}
