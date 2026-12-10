import { describe, expect, it } from "vitest";
import { describeDesign } from "@/lib/crm/public-quote";
import { customerQuoteOptions } from "@/lib/crm/customer-quote-branding";
import { contractAnatomy } from "@/lib/quote/contract-anatomy";
import {
  SMARTPRIVACY_CUSTOMER_OPTION_KEYS,
  SUNDANCE_CELLULAR_CUSTOMER_OPTION_KEYS,
  WOOD_CUSTOMER_OPTION_KEYS,
  isCustomerHiddenOptionKey,
} from "@/lib/quote/customer-option-visibility";
import type { CrmQuoteDesign } from "@/lib/crm/types";
import { getQuoteDesignDetails } from "./quoteDesignDetails";
import type { SalesQuoteDesign } from "@mts/types/quote";

function design(options_json: Record<string, unknown>, extra: Partial<SalesQuoteDesign> = {}): SalesQuoteDesign {
  return {
    id: "design-1",
    line_item_id: "line-1",
    variant: "A",
    product_type: "Roller Shades",
    supplier: "Norman",
    material: null,
    louver_size: null,
    tilt_type: null,
    hinge_color: null,
    panel_config: null,
    mount_type: "Inside Mount",
    shade_type: null,
    lift_system: "PrecisionLift Cordless",
    valance: "Fabric Valance",
    fabric: "Charlotte Light Filtering Silverstone",
    motor_type: null,
    remote_type: null,
    hard_surface_install: false,
    ladder_over_15ft: false,
    requires_takedown: false,
    unit_price: 498,
    notes: "L1; staff routing note",
    options_json,
    created_at: "",
    ...extra,
  };
}

const customer = (row: SalesQuoteDesign) => getQuoteDesignDetails(row, { audience: "customer" });
const text = (rows: { label: string; value: string }[]) => rows.map((row) => `${row.label}: ${row.value}`).join("\n");

describe("customer option visibility", () => {
  it.each([
    ["live_record_path", "live_"],
    ["internal_cost", "internal_"],
    ["onyx_portal_product", "onyx_portal_"],
    ["assumption_mount", "assumption_"],
    ["manual_tag", "manual_"],
    ["status_flag", "_flag"],
    ["status_flags", "_flags"],
    ["flag", "key"],
    ["flags", "key"],
    ["msrp_note", "_note"],
    ["remote_line_net", "_net"],
    ["line_ref", "key"],
    ["quote_ref", "key"],
    ["observed_at", "key"],
    ["portal_draft_id", "key"],
    ["msrp", "key"],
    ["msrp_shown", "key"],
    ["price_basis", "key"],
    ["norman_defaults", "key"],
    ["height_assumption", "key"],
    ["width_basis", "key"],
    ["onyx_draft_id", "key"],
    ["top_treatment_class", "key"],
    ["cordless_reason", "key"],
    ["remotes_and_wands_in_line", "key"],
    ["charging_port_socket", "spec"],
    ["port_color", "spec"],
    ["power_location", "spec"],
    ["charging_wand_qty", "spec"],
    ["hub", "spec"],
    ["hub_qty", "spec"],
    ["repeater", "spec"],
    ["smartsense", "spec"],
    ["extension_pole", "spec"],
    ["remote_qty", "spec"],
    ["charger_qty", "spec"],
    ["remote_channels", "spec"],
    ["no_motor", "spec"],
    ["no_remote", "spec"],
    ["bracket", "spec"],
    ["roll_type", "spec"],
    ["hem_bar", "spec"],
    ["hardware_color", "spec"],
    ["end_cap", "spec"],
    ["control_side", "spec"],
    ["bottom_rail_color", "bottom_rail_"],
    ["valance_return_size", "spec"],
    ["back_fabric_collection", "spec"],
    ["back_fabric_color_code", "spec"],
    ["back_fabric_color_name", "spec"],
    ["back_fabric_type", "spec"],
    ["fabric_pattern_code", "spec"],
    ["flags", "key"],
    ["FLAGS", "key"],
    ["billable_sqft", "key"],
    ["billableSqft", "key"],
    ["t_post", "key"],
    ["t_post_count", "key"],
  ])("hides %s (%s) on the customer view and keeps it for staff", (key) => {
    const row = design({ [key]: "internal-value", fabric_color_name: "Silverstone" });
    expect(isCustomerHiddenOptionKey(key)).toBe(true);
    expect(text(customer(row))).not.toContain("internal-value");
    expect(text(getQuoteDesignDetails(row))).toContain("internal-value");
  });

  it("documents the configurator allowlists and hides everything else in those families", () => {
    expect(WOOD_CUSTOMER_OPTION_KEYS).toEqual([]);
    expect(SMARTPRIVACY_CUSTOMER_OPTION_KEYS).toEqual([]);
    expect([...SUNDANCE_CELLULAR_CUSTOMER_OPTION_KEYS]).toEqual([
      "sundance_cellular_system",
      "sundance_cellular_rail_color",
      "sundance_cellular_shape",
      "sundance_cellular_stack",
    ]);
    const row = design({
      wood_bracket_installation: "Top Support",
      wood_wand_drop: "60",
      smartprivacy_hold_down: "Yes",
      smartprivacy_mount_fit: "Flush",
      sundance_cellular_system: "Cordless",
      sundance_cellular_rail_color: "Off White",
      sundance_cellular_shape: "Circle",
      sundance_cellular_stack: "Center Split",
      sundance_cellular_bottom_program_id: "sundance_cellular_p9_t1",
      sundance_cellular_template_reference: "private-template",
      sundance_cellular_mount_depth: 4,
      sundance_cellular_accessory_situo_5_qty: 1,
    });
    const shown = text(customer(row));
    expect(shown).toContain("Sundance Cellular System: Cordless");
    expect(shown).toContain("Sundance Cellular Rail Color: Off White");
    expect(shown).toContain("Sundance Cellular Shape: Circle");
    expect(shown).toContain("Sundance Cellular Stack: Center Split");
    expect(shown).not.toMatch(/Top Support|Bracket Installation|Flush|private-template|p9_t1|Situo|Mount Depth|Wand Drop|Hold-Down/i);
    expect(text(getQuoteDesignDetails(row))).toContain("Top Support");
  });

  it("skips nested objects, including internal_spec_v1, without printing their fields", () => {
    const row = design({
      internal_spec_v1: { hem_bar: "Fabric-Wrapped", line_ref: "L1" },
      selected_finishes: ["White"],
    }, { notes: null });
    const shown = text(customer(row));
    expect(shown).not.toMatch(/internal_spec|Fabric-Wrapped|Line Ref|L1/);
    expect(shown).toContain("Selected Finishes: White");
    expect(text(getQuoteDesignDetails(row))).not.toContain("Fabric-Wrapped");
  });

  it("prints a customer note as Notes and does not print staff design.notes", () => {
    const fromOption = customer(design({ customer_note: "Match the kitchen trim" }));
    expect(fromOption).toContainEqual({ label: "Notes", value: "Match the kitchen trim" });
    expect(text(fromOption)).not.toContain("staff routing");
    const withDesignNote = design({});
    (withDesignNote as SalesQuoteDesign & { customer_notes?: string }).customer_notes = "Use the existing valance";
    const fromDesign = customer(withDesignNote);
    expect(fromDesign).toContainEqual({ label: "Notes", value: "Use the existing valance" });
    expect(getQuoteDesignDetails(design({})).some((row) => row.value === "L1; staff routing note")).toBe(true);
  });

  it("falls back to the contract design note and leaves the staff view unchanged", () => {
    const contractNote = "Face Fabric- Lasso White / Relaxed Roman";
    const notesOnly = customer(design({}, { notes: contractNote }));
    expect(notesOnly).toContainEqual({ label: "Notes", value: contractNote });

    const customerWins = customer(design({ customer_note: "Match the kitchen trim" }, { notes: contractNote }));
    expect(customerWins.filter((row) => row.label === "Notes")).toEqual([
      { label: "Notes", value: "Match the kitchen trim" },
    ]);
    expect(text(customerWins)).not.toContain(contractNote);

    const blank = customer(design({ customer_note: "  ", customer_notes: "\n" }, { notes: "   " }));
    expect(blank.some((row) => row.label === "Notes")).toBe(false);

    const staffSource = design({ customer_note: "Match the kitchen trim" }, { notes: contractNote });
    expect(getQuoteDesignDetails(staffSource).filter((row) => row.label === "Notes")).toEqual([
      { label: "Notes", value: contractNote },
    ]);
    expect(getQuoteDesignDetails(design({}, { notes: "   " })).filter((row) => row.label === "Notes")).toEqual([
      { label: "Notes", value: "   " },
    ]);
  });

  it("labels discount_percent as Discount with a percent sign", () => {
    expect(customer(design({ discount_percent: 10 }))).toContainEqual({ label: "Discount", value: "10%" });
    expect(customer(design({ discount_percent: 0 })).some((row) => row.label === "Discount")).toBe(false);
    expect(getQuoteDesignDetails(design({ discount_percent: 10 }))).toContainEqual({ label: "Discount Percent", value: "10" });
    expect(customerQuoteOptions(["Discount Percent: 10", "Discount Amount: 40", "Fabric: Charlotte"])).toEqual([
      "Discount: 10%",
      "Fabric: Charlotte",
    ]);
  });

  it("renders a sent-quote fixture shaped like 805-0600A without internal fields", () => {
    const row = design({
      authoritative_once_total: 12,
      authoritative_price_status: "authoritative",
      bracket: "Top Mount Bracket",
      catalog_manufacturer: "Norman",
      catalog_product_id: "roller",
      control_type: "Cordless",
      customer_charges: { total: 39 },
      discount_amount: 51,
      discount_percent: 10,
      discount_source_price: 549,
      end_cap: "Silver",
      fabric_color_code: "F2176",
      fabric_color_name: "Silverstone",
      hardware_color: "Bianca",
      hem_bar: "Fabric-Wrapped",
      line_ref: "L1",
      live_base_net: 80,
      live_combined_net: 100,
      live_lookup_source: "portal",
      live_record_path: "live/805-0600A.json",
      live_spec_hash: "abc",
      manual_customer_charge_policy: "blind-shade-install-ship-v1",
      manual_merchandise_unit_price: 400,
      manual_price_override: true,
      msrp_note: "list not shown by site",
      norman_defaults: true,
      observed_at: "2026-11-01T00:00:00Z",
      portal_draft_id: "portal-draft",
      queue_fees_excluded_note: "fees excluded",
      quote_lab_product_id: "roller",
      quote_ref: "805-0600A",
      roll_type: "Standard Roll",
      roller_application: "Single Shade",
      roller_top_treatment: "Fabric Valance - Raceway Included",
      top_treatment_class: "Fabric Valance",
      valance_color: "Silverstone",
      valance_style: "Fabric Valance",
      internal_spec_v1: { control_side: "Left", secret: "do-not-print" },
    }, { notes: null });
    const shown = text(customer(row));
    expect(shown).toContain("Discount: 10%");
    expect(shown).toContain("Fabric Color: F2176 - Silverstone");
    expect(shown).toContain("Valance Style: Fabric Valance");
    expect(shown).toContain("Roller Top Treatment: Fabric Valance - Raceway Included");
    for (const leaked of [
      "Line Ref", "Quote Ref", "Observed At", "Portal Draft", "Msrp", "Price Basis",
      "Norman Defaults", "Live Record", "Manual ", "staff routing", "Top Mount Bracket",
      "Fabric-Wrapped", "Bianca", "Standard Roll", "Top Treatment Class", "do-not-print",
      "fees excluded", "authoritative",
    ]) {
      expect(shown).not.toContain(leaked);
    }
    expect(getQuoteDesignDetails(row).some((detail) => detail.label === "Line Ref")).toBe(true);
  });
});

describe("already-sent customer projection", () => {
  it("hides imported review flags in live and frozen customer quotes without changing staff records", () => {
    const flags = [
      "COST_BASIS: GRID_SHEET",
      "MARGIN: 2.5 by mike",
      "OPTION_ADDER_OPEN: beige liner NOT in cost or sell (unresolved, ack 86118 vs invoice 107949)",
      "STYLE_UNVERIFIED: waterfall vs flat",
      "ASSUMED: cordless lift",
    ];
    const row = design({ flags, liner: "Beige light-filtering", customer_note: "Match the adjacent shade" });
    const staffDetails = getQuoteDesignDetails(row);
    expect(text(staffDetails)).toContain(flags.join(", "));
    expect(text(customer(row))).not.toContain("COST_BASIS");
    expect(customer(row)).toContainEqual({ label: "Liner", value: "Beige light-filtering" });

    const source = {
      id: "design",
      product_id: "woven",
      price_breakdown: { source: "mts_805_bookkeeping", productType: "Woven Wood Shades", optionsJson: row.options_json, details: staffDetails },
      details: {},
    } as unknown as CrmQuoteDesign;
    const projected = describeDesign(source).options;
    const formatted = customerQuoteOptions(staffDetails.map(({ label, value }) => `${label}: ${value}`));
    const anatomy = contractAnatomy("Woven Wood Shades", staffDetails.map(({ label, value }) => `${label}: ${value}`), "", "customer");
    for (const shown of [projected.join("\n"), formatted.join("\n"), JSON.stringify(anatomy)]) {
      expect(shown).not.toMatch(/Flags|COST_BASIS|MARGIN|OPTION_ADDER_OPEN|STYLE_UNVERIFIED|ASSUMED/);
      expect(shown).toContain("Beige light-filtering");
    }
    expect(projected).toContain("Notes: Match the adjacent shade");
    expect(row.options_json.flags).toEqual(flags);
    expect(getQuoteDesignDetails(row)).toEqual(staffDetails);
    expect(row.unit_price).toBe(498);
  });

  it("hides frozen manufacturer specs and staff notes, and shows a saved customer note and discount", () => {
    const source = {
      id: "design",
      product_id: "roller",
      price_breakdown: {
        source: "mts_805_bookkeeping",
        productType: "Roller Shades",
        optionsJson: { customer_note: "Match the adjacent shade" },
        details: [
          { label: "Fabric", value: "Charlotte Light Filtering" },
          { label: "Line Ref", value: "L1" },
          { label: "Live Record Path", value: "live/805-0600A.json" },
          { label: "Hem Bar", value: "Fabric-Wrapped" },
          { label: "Control Side", value: "Left" },
          { label: "Top Treatment Class", value: "Fabric Valance" },
          { label: "Discount Percent", value: "10" },
          { label: "Notes", value: "L1; staff routing note" },
          { label: "Hardware Color", value: "Nature" },
        ],
      },
      details: {},
    } as unknown as CrmQuoteDesign;
    const projected = describeDesign(source);
    expect(projected.options).toEqual([
      "Fabric: Charlotte Light Filtering",
      "Discount: 10%",
      "Hardware Color: Nature",
      "Notes: Match the adjacent shade",
    ]);
  });

  it("omits moved manufacturer specs from a frozen 0600-style customer configuration", () => {
    const source = {
      id: "design",
      product_id: "roller",
      fabric: "Charlotte",
      price_breakdown: {},
      details: {
        quote_v2_customer_configuration: {
          manufacturerId: "Norman",
          selections: {
            fabric: "Charlotte Light Filtering Silverstone",
            hem_bar: "Fabric-Wrapped",
            top_treatment_class: "Fabric Valance",
            roller_top_treatment: "Fabric Valance - Raceway Included",
            mount_type: "Inside Mount",
            control_side: "Left",
            wood_wand_drop: "60",
            smartprivacy_hold_down: "Yes",
          },
        },
      },
    } as unknown as CrmQuoteDesign;
    const shown = describeDesign(source).options.join("\n");
    expect(shown).toContain("Fabric: Charlotte Light Filtering Silverstone");
    expect(shown).toContain("Top treatment: Fabric Valance - Raceway Included");
    expect(shown).toContain("Mount type: Inside Mount");
    expect(shown.split("\n").filter((line) => line.startsWith("Top treatment"))).toEqual([
      "Top treatment: Fabric Valance - Raceway Included",
    ]);
    expect(shown).not.toMatch(/Hem bar|Control side|Wand Drop|Hold-Down/i);
  });
});
