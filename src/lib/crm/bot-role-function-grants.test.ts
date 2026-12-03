import { readFileSync, readdirSync } from "node:fs";
import { describe, expect, it } from "vitest";

const file = "supabase/migrations/20261129160000_bot_role_function_grants.sql";
const sql = readFileSync(file, "utf8");
const executable = sql.replace(/--.*$/gm, "");

const quoteFunctions = [
  "public.create_quote_v2_draft(text, uuid, jsonb)",
  "public.mutate_quote_v2_structure(uuid, bigint, text, uuid, jsonb)",
  "public.set_sales_quote_line_price(uuid, uuid, text, numeric, uuid, bigint, uuid, boolean)",
  "public.quote_next_required_field(jsonb, text, text)",
  "public.quote_validate_tapped_value(jsonb, text, text, text, jsonb)",
  "public.quote_sequence_resolve_version(text, text, text)",
  "public.quote_sequence_field_answer(jsonb, text, text, text, text)",
  "public.quote_sequence_applies_state(jsonb, jsonb, text, text, text, integer)",
  "public.quote_sequence_value_blank(jsonb)",
  "public.quote_sequence_answer_conflict(jsonb, text, text, text, text)",
  "public.quote_sequence_typed_valid(text, jsonb, integer)",
  "public.quote_sequence_matching_choices(text, text, text, text, jsonb)",
  "public.quote_sequence_when_matches(jsonb, jsonb)",
];

const writerTables = [
  "crm_email_intake_events",
  "crm_quote_bookkeeping_entries",
  "crm_vendor_order_drafts",
  "crm_order_cogs_emails",
  "crm_activity_events",
  "crm_quote_bookkeeping_payments",
  "crm_installation_invoice_emails",
];

const quoteReadTables = [
  "crm_customers",
  "quote_category_field_sequence",
  "quote_catalog_field_choice",
  "quote_sequence_field_alias",
  "quote_sequence_catalog_gap",
];

describe("bot role function grants migration", () => {
  it("sorts after the lock migration and stays additive", () => {
    // Keep the historical dependency ordering independent of later migrations.
    const names = readdirSync("supabase/migrations").filter((name) => name.endsWith(".sql") && name <= "20261202120000_email_intake_payment_void.sql").sort();
    expect(names.at(-1)).toBe("20261202120000_email_intake_payment_void.sql");
    expect(names.at(-2)).toBe("20261130145948_owner_payment_alerts.sql");
    expect(names.at(-3)).toBe("20261129223000_po_and_side_mark_format.sql");
    expect(names.at(-4)).toBe("20261129203000_crm_staff_text_policy.sql");
    expect(names.at(-5)).toBe("20261129180000_crm_staff_escalations.sql");
    expect(names.at(-6)).toBe("20261129160000_bot_role_function_grants.sql");
    expect(names.at(-7)).toBe("20261129150000_lock_security_definer_functions.sql");
    expect(executable).not.toMatch(/\bdrop\b/i);
    expect(executable).not.toMatch(/\bdelete\s+from\b/i);
    expect(executable).not.toMatch(/\balter\s+table\b/i);
    expect(executable).not.toMatch(/\balter\s+role\b/i);
    expect(executable).not.toMatch(/\bwith\s+login\b/i);
    expect(executable).not.toMatch(/\bbypassrls\b/i);
    expect(executable).not.toMatch(/\bpassword\b/i);
    expect(executable).not.toMatch(/\brevoke\b/i);
    expect(executable).not.toMatch(/\bto\s+public\b/i);
    expect(executable).not.toMatch(/\bgrant\b[^;]*\bto\s+bot_fetch_readonly\b/i);
    expect(executable).not.toMatch(/grant execute on function %s to bot_crm_writer/);
    expect(executable).not.toMatch(/grant execute on function %s to bot_fetch_readonly/);
    expect(executable).not.toMatch(/crm_create_commission_payment_batch|claim_crm_feedback_request|to service_role/);
    expect(sql).toContain("set_sales_quote_line_price has no auth.role() check");
  });

  it("names the quote-builder functions and the writer tables from the call sites", () => {
    for (const signature of quoteFunctions) expect(sql).toContain(`'${signature}'`);
    expect(sql).toContain("grant execute on function %s to bot_quote_builder");
    for (const table of [...writerTables, ...quoteReadTables]) expect(sql).toContain(`'${table}'`);
    for (const denied of [
      "prepare_quote_v2_customer_send",
      "allocate_stripe_payment",
      "reconcile_square_quote_payment",
      "allocate_square_payment",
      "apply_crm_quote_shipped_date",
      "allocate_805_quote_id",
      "set_quote_live_margin",
      "reserve_native_quote",
      "accept_native_quote",
      "crm_create_ken_payment",
    ]) {
      expect(executable).not.toContain(denied);
    }
  });
});
