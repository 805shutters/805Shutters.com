import { createClient } from "@supabase/supabase-js";
import { applyConciergeBackfill, assert805BackfillTarget, planConciergeBackfill } from "../src/lib/crm/concierge-backfill";

async function main() {
  const args = process.argv.slice(2);
  if (args.includes("--help")) {
    console.log("Usage: npx tsx scripts/backfill-concierge.ts [--apply]\nDefault: read-only inventory and manager lookup. --apply enqueues missing customers and records verified existing agents; it never delivers webhooks or texts.");
    return;
  }
  if (args.some(arg => arg !== "--apply")) throw new Error("Unknown option. Use --help.");
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL || "";
  assert805BackfillTarget(url);
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!key) throw new Error("SUPABASE_SERVICE_ROLE_KEY is required.");
  const client = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
  const plan = await planConciergeBackfill(client, process.env);
  console.table(plan.map(({ customer_key, customer_name, event_id, source_type, state }) => ({ customer_key, customer_name, event_id, source_type, state })));
  console.log(await applyConciergeBackfill(client, plan, args.includes("--apply")));
}
main().catch(error => { console.error(error instanceof Error ? error.message : "Backfill failed."); process.exitCode = 1; });
