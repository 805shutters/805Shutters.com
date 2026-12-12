import type { SupabaseClient } from "@supabase/supabase-js";
import { describe, expect, it, vi } from "vitest";
import { repriceExactQuoteBuilderForQuoteLabPreview } from "@/lib/quote-lab/exact-backend";
import { QUOTE_V2_ROLLER_PREVIEW_VERSION } from "@/lib/quote-v2/catalog";
import { createImmutablePriceSnapshot } from "@/lib/quote-v2/engine";
import { prepareSalesQuoteV2PricingBatch } from "./sales-quote-v2-price-save";
import type {
  SalesQuoteDesign,
  SalesQuoteLineItem,
} from "@mts/types/quote";
import {
  guardV2SalesQuoteBeforeLegacySend,
  isServerMarkedV2SalesQuote,
  V2_CUSTOMER_SEND_PREPARATION_IMPLEMENTED,
  V2_PRODUCTION_SEND_PERSISTENCE_READY,
} from "./sales-quote-v2-send-guard";
import {
  prepareV2CustomerSendPayload,
  prepareV2CustomerSendPayloadFromDatabase,
  serverCatalogVersionForV2Product,
  projectV2CustomerRetailPrice,
} from "./sales-quote-v2-send";

describe("send catalog effective dates", () => {
  it("prepares a newly priced September quote for customer delivery", () => {
    const line = rollerLine();
    const original = unpricedRollerDesign();
    const { prepared } = prepareSalesQuoteV2PricingBatch({
      lines: [line], selectedDesigns: [original], serverDate: "2026-09-10",
    });
    const priced = prepared[0].rpcResult;
    expect(priced.priceStatus).toBe("authoritative");
    const snapshot = priced.authoritativeSnapshot as ReturnType<typeof createImmutablePriceSnapshot>;
    const design = {
      ...original,
      unit_price: Number(snapshot.retail.unitPrice),
      quote_v2_selection: priced.selection as unknown as Record<string, unknown>,
      quote_v2_price_status: "authoritative" as const,
      quote_v2_selection_fingerprint: String(priced.selectionFingerprint),
      quote_v2_priced_catalog_version: String(priced.catalogVersion),
      current_v2_snapshot_id: SNAPSHOT_ID,
    };
    const payload = prepareV2CustomerSendPayload({
      quote: authoritativeQuote(Number(snapshot.retail.total), { quote_v2_catalog_version: priced.catalogVersion }),
      lineItems: [line], designs: [design], serverDate: "2026-09-10",
      snapshots: [{
        id: SNAPSHOT_ID, quote_id: line.quote_id, line_item_id: line.id,
        design_id: design.id, quote_revision: QUOTE_REVISION,
        selection_fingerprint: priced.selectionFingerprint, catalog_version: priced.catalogVersion,
        retail_total: snapshot.retail.total, retail_snapshot: snapshot,
      }],
    });
    expect(payload.total).toBe(846);
    expect(payload.lines[0].price.customerCharges?.total).toBe(78);
    expect(payload.lines[0].quantity).toBe(2);
  });

  it.each([
    ["roller", "2026-09-01", "805-v2-norman-roller-2026-08-01-msrp-r1-pg4-2026-09-r2"],
    ["roman", "2026-09-01", "805-v2-norman-2026-07-msrp-r1-assortment-2026-09-r1"],
    ["citylights_aluminum", "2026-09-01", "805-v2-norman-2026-07-msrp-r1-citylights-2026-08-r1"],
    ["perfectsheer", "2026-08-11", "805-v2-norman-2026-07-msrp-r1-assortment-2026-08-11-r1"],
    ["roller", "2026-08-31", "805-v2-norman-roller-2026-08-01-msrp-r1"],
    ["polar_all_seasons_screen", "2026-09-10", "805-v2-polar-all-seasons-2026-07-retail-cost-freight-r2"],
  ])("accepts the current server catalog for %s on %s", (product, date, expected) => {
    expect(serverCatalogVersionForV2Product(product, date)).toBe(expected);
  });
});

const SNAPSHOT_ID = "55555555-5555-4555-8555-555555555555";
const QUOTE_REVISION = 7;

function rollerLine(): SalesQuoteLineItem & { selected_design_id: string } {
  return {
    id: "line-v2",
    quote_id: "quote-v2",
    room_name: "Living Room",
    product_type: "Roller Shades",
    width_whole: 36,
    width_fraction: "0",
    height_whole: 60,
    height_fraction: "0",
    quantity: 2,
    sort_order: 0,
    created_at: "2026-07-20T00:00:00.000Z",
    selected_design_id: "design-v2-a",
  };
}

function unpricedRollerDesign(): SalesQuoteDesign {
  return {
    id: "design-v2-a",
    line_item_id: "line-v2",
    variant: "A",
    product_type: "Roller Shades",
    supplier: "Norman",
    material: null,
    louver_size: null,
    tilt_type: null,
    hinge_color: null,
    panel_config: null,
    mount_type: "Inside Mount",
    shade_type: "Single",
    lift_system: "Cordless",
    valance: "No Top Treatment",
    fabric: "Amelia",
    motor_type: null,
    remote_type: null,
    hard_surface_install: false,
    ladder_over_15ft: false,
    requires_takedown: false,
    unit_price: 0,
    notes: null,
    options_json: {
      quote_v2_backend: true,
      quote_lab_product_id: "roller",
      fabric_product_id: "roller",
      fabric_program_id: "roller_cordless_fabric_price_group_2_pg2",
      quote_v2_catalog_version: QUOTE_V2_ROLLER_PREVIEW_VERSION,
      quote_v2_catalog_as_of: "2026-08-01",
      fabric_color_collection: "Amelia",
      fabric_color_code: "F1484",
      fabric_color_name: "Mist Gray",
      roller_application: "Single",
      top_treatment_class: "No Top Treatment",
      tube_class: "All Tubes",
      roller_region_scope: "ca_ma",
      shipping_region: "continental_us",
    },
    created_at: "2026-07-20T00:00:00.000Z",
  };
}

function authoritativeRollerFixture() {
  const line = rollerLine();
  const unpriced = unpricedRollerDesign();
  const repriced = repriceExactQuoteBuilderForQuoteLabPreview({
    lines: [line],
    designs: [unpriced],
    selectedVariantByLine: { [line.id]: "A" },
  });
  if (!("backend" in repriced) || repriced.backend !== "v2") {
    throw new Error("Expected V2 pricing.");
  }
  const result = repriced.designs[0]?.result;
  if (!result?.ok) throw new Error(result?.error || "Expected authoritative pricing.");
  const snapshot = createImmutablePriceSnapshot(result);
  const design = {
    ...unpriced,
    unit_price: result.unitPrice,
    options_json: {
      ...unpriced.options_json,
      authoritative_price_status: "authoritative",
      priced_selection_fingerprint: result.selectionFingerprint,
      priced_catalog_version: result.catalogVersion,
      authoritative_v2_snapshot: {
        ...snapshot,
        retail: {
          ...snapshot.retail,
          dealer_cost: 999,
          freight_cost: 55,
          multiplier: 2.5,
          margin: 0.6,
          internalCost: { landedCostTotal: 1_054 },
          options_json: { secret: "must-not-leak" },
        },
      },
    },
    quote_v2_selection: repriced.designs[0]
      .selection as unknown as Record<string, unknown>,
    quote_v2_price_status: "authoritative",
    quote_v2_selection_fingerprint: result.selectionFingerprint,
    quote_v2_priced_catalog_version: result.catalogVersion,
    current_v2_snapshot_id: SNAPSHOT_ID,
  } satisfies SalesQuoteDesign & {
    quote_v2_price_status: string;
    quote_v2_selection_fingerprint: string;
    quote_v2_priced_catalog_version: string;
    current_v2_snapshot_id: string;
  };
  const storedSnapshot = {
    id: SNAPSHOT_ID,
    quote_id: "quote-v2",
    line_item_id: line.id,
    design_id: design.id,
    quote_revision: QUOTE_REVISION,
    selection_fingerprint: result.selectionFingerprint,
    catalog_version: result.catalogVersion,
    retail_total: result.total,
    retail_snapshot: {
      ...snapshot,
      retail: {
        ...snapshot.retail,
        dealer_cost: 999,
        freight_cost: 55,
        multiplier: 2.5,
        margin: 0.6,
        internalCost: { landedCostTotal: 1_054 },
        options_json: { secret: "must-not-leak" },
      },
    },
  };
  return { line, design, storedSnapshot, total: result.total };
}

function authoritativeQuote(
  total: number,
  overrides: Record<string, unknown> = {},
) {
  return {
    id: "quote-v2",
    status: "draft",
    quote_v2_backend: true,
    quote_v2_status: "priced",
    quote_v2_revision: QUOTE_REVISION,
    quote_v2_catalog_version: QUOTE_V2_ROLLER_PREVIEW_VERSION,
    total_amount: total,
    ...overrides,
  };
}

describe("V2 customer retail projection", () => {
  it("keeps Onyx internal pricing area out while retaining measured opening dimensions", () => {
    const projected = projectV2CustomerRetailPrice({
      ok: true,
      productId: "onyx_shutters",
      programId: "vinyl",
      programName: "Vinyl",
      matchedWidth: 30,
      matchedHeight: 72,
      // Even a malformed/stale stored snapshot cannot leak the internal
      // frame-pricing area into the customer-safe DTO.
      sqft: 18.42,
      billableSqft: 18.5,
      base: 500,
      surchargeLines: [],
      unitPrice: 500,
      discountPercent: 0,
      discountAmount: 0,
      quantity: 1,
      onceTotal: 0,
      total: 500,
    });

    expect(projected).toMatchObject({
      productId: "onyx_shutters",
      programId: "vinyl",
      matchedWidth: 30,
      matchedHeight: 72,
      total: 500,
    });
    expect(projected).not.toHaveProperty("sqft");
    expect(projected).not.toHaveProperty("billableSqft");
  });

  it("continues to require catalog-match geometry for non-Onyx products", () => {
    expect(() =>
      projectV2CustomerRetailPrice({
        ok: true,
        productId: "roller",
        programId: "group_1",
        programName: "Group 1",
        base: 500,
        surchargeLines: [],
        unitPrice: 500,
        discountPercent: 0,
        discountAmount: 0,
        quantity: 1,
        onceTotal: 0,
        total: 500,
      }),
    ).toThrow("Matched width is missing");
  });
});

function persistedV2Supabase(
  rows: Record<string, Array<Record<string, unknown>>>,
) {
  const selects: Array<{ table: string; columns: string }> = [];
  const client = {
    from(table: string) {
      let selectedColumns = "*";
      const filters: Array<
        | { kind: "eq"; column: string; value: unknown }
        | { kind: "in"; column: string; values: unknown[] }
      > = [];
      const evaluate = () =>
        (rows[table] ?? []).filter((row) =>
          filters.every((filter) =>
            filter.kind === "eq"
              ? (row[filter.column] ?? null) === filter.value
              : filter.values.includes(row[filter.column]),
          ),
        );
      const query = {
        select(columns: string) {
          selectedColumns = columns;
          selects.push({ table, columns });
          return query;
        },
        is(column: string, value: null) {
          filters.push({ kind: "eq", column, value });
          return query;
        },
        eq(column: string, value: unknown) {
          filters.push({ kind: "eq", column, value });
          return query;
        },
        async in(column: string, values: unknown[]) {
          filters.push({ kind: "in", column, values });
          return { data: evaluate(), error: null };
        },
        async order(column: string, options: { ascending?: boolean } = {}) {
          const direction = options.ascending === false ? -1 : 1;
          const data = [...evaluate()].sort((left, right) =>
            Number(left[column] ?? 0) > Number(right[column] ?? 0)
              ? direction
              : Number(left[column] ?? 0) < Number(right[column] ?? 0)
                ? -direction
                : 0,
          );
          return { data, error: null };
        },
        async maybeSingle() {
          const row = evaluate()[0];
          const data = !row ? null : selectedColumns === "*" ? row : Object.fromEntries(selectedColumns.split(",").map(column => [column, row[column]]));
          return { data, error: null };
        },
      };
      return query;
    },
  };
  return { client: client as unknown as SupabaseClient, selects };
}

describe("V2 production send boundary", () => {
  it("exposes the dedicated production V2 send capability", () => {
    expect(V2_CUSTOMER_SEND_PREPARATION_IMPLEMENTED).toBe(true);
    expect(V2_PRODUCTION_SEND_PERSISTENCE_READY).toBe(true);
  });

  it("opts in only from a strict server quote-row marker", () => {
    expect(isServerMarkedV2SalesQuote({ quote_v2_backend: true })).toBe(true);
    expect(isServerMarkedV2SalesQuote({ quote_v2_backend: "true" })).toBe(false);
    expect(
      isServerMarkedV2SalesQuote({
        designs: [{ options_json: { quote_v2_backend: true } }],
      }),
    ).toBe(false);
  });

  it("leaves the legacy path entirely untouched", async () => {
    const from = vi.fn();
    const result = await guardV2SalesQuoteBeforeLegacySend(
      { from } as unknown as SupabaseClient,
      { id: "legacy", quote_v2_backend: false },
    );
    expect(result).toBeNull();
    expect(from).not.toHaveBeenCalled();
  });

  it("revalidates selected-only snapshots and emits a retail-only customer payload", () => {
    const { line, design, storedSnapshot, total } = authoritativeRollerFixture();
    const payload = prepareV2CustomerSendPayload({
      quote: authoritativeQuote(total),
      lineItems: [line],
      designs: [
        design,
        {
          ...design,
          id: "design-v2-b",
          variant: "B",
          unit_price: 99_999,
        },
      ],
      snapshots: [storedSnapshot],
      serverDate: "2026-08-01",
    });

    expect(payload.backend).toBe("authoritative_v2");
    expect(payload.total).toBe(total);
    expect(payload.lines).toHaveLength(1);
    expect(payload.lines[0]).toMatchObject({
      selectedDesignId: "design-v2-a",
      selectedVariant: "A",
      quantity: 2,
    });
    const serialized = JSON.stringify(payload);
    for (const forbidden of [
      "dealer_cost",
      "freight_cost",
      "multiplier",
      "margin",
      "internalCost",
      "landedCostTotal",
      "options_json",
      "wholesale",
      "authoritative_price",
    ]) {
      expect(serialized).not.toContain(forbidden);
    }
    expect(serialized).not.toContain("must-not-leak");
    expect(serialized).not.toContain("99999");
  });

  it("cannot activate the future Roller appendix before its production effective date", () => {
    const { line, design, storedSnapshot, total } = authoritativeRollerFixture();
    expect(() =>
      prepareV2CustomerSendPayload({
        quote: authoritativeQuote(total),
        lineItems: [line],
        designs: [design],
        snapshots: [storedSnapshot],
        serverDate: "2026-07-31",
      }),
    ).toThrow("Authoritative V2 validation blocked sending");
  });

  it("allows an explicit send-as-is choice to use only the immutable saved retail snapshot", () => {
    const { line, design, storedSnapshot, total } = authoritativeRollerFixture();
    const payload = prepareV2CustomerSendPayload({
      quote: authoritativeQuote(total),
      lineItems: [line],
      designs: [design],
      snapshots: [storedSnapshot],
      sendAsIs: true,
      serverDate: "2026-07-31",
    });

    expect(payload.total).toBe(total);
    expect(payload.lines).toHaveLength(1);
    expect(payload.lines[0].price.total).toBe(total);
    expect(JSON.stringify(payload)).not.toMatch(
      /dealer_cost|freight_cost|internalCost|margin|options_json/,
    );
  });

  it("uses the Los Angeles midnight boundary when the default send date is derived", () => {
    const { line, design, storedSnapshot, total } = authoritativeRollerFixture();
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date("2026-08-01T06:59:59.999Z"));
      expect(() =>
        prepareV2CustomerSendPayload({
          quote: authoritativeQuote(total),
          lineItems: [line],
          designs: [design],
          snapshots: [storedSnapshot],
        }),
      ).toThrow("Authoritative V2 validation blocked sending");

      vi.setSystemTime(new Date("2026-08-01T07:00:00.000Z"));
      expect(
        prepareV2CustomerSendPayload({
          quote: authoritativeQuote(total),
          lineItems: [line],
          designs: [design],
          snapshots: [storedSnapshot],
        }).total,
      ).toBe(total);
    } finally {
      vi.useRealTimers();
    }
  });

  it("rejects a stale fingerprint and a quote total that includes alternatives", () => {
    const { line, design, storedSnapshot, total } = authoritativeRollerFixture();
    const stale = {
      ...design,
      quote_v2_selection_fingerprint: `sha256:${"0".repeat(64)}`,
    };
    expect(() =>
      prepareV2CustomerSendPayload({
        quote: authoritativeQuote(total),
        lineItems: [line],
        designs: [stale],
        snapshots: [storedSnapshot],
        serverDate: "2026-08-01",
      }),
    ).toThrow("stale selection fingerprint");

    expect(() =>
      prepareV2CustomerSendPayload({
        quote: authoritativeQuote(total + 99_999),
        lineItems: [line],
        designs: [design],
        snapshots: [storedSnapshot],
        serverDate: "2026-08-01",
      }),
    ).toThrow("stored quote total does not match");
  });

  it("accepts an older selected snapshot revision but rejects future revisions and identity tampering", () => {
    const { line, design, storedSnapshot, total } = authoritativeRollerFixture();
    const prepare = (
      quote: Record<string, unknown>,
      selectedDesign = design,
      snapshot = storedSnapshot,
    ) =>
      prepareV2CustomerSendPayload({
        quote,
        lineItems: [line],
        designs: [selectedDesign],
        snapshots: [snapshot],
        serverDate: "2026-08-01",
      });

    expect(() =>
      prepare(authoritativeQuote(total, { quote_v2_status: "stale" })),
    ).toThrow("unfinished pricing");
    expect(
      prepare(authoritativeQuote(total, { quote_v2_revision: QUOTE_REVISION + 1 }))
        .total,
    ).toBe(total);
    expect(() =>
      prepare(authoritativeQuote(total), design, {
        ...storedSnapshot,
        quote_revision: QUOTE_REVISION + 1,
      }),
    ).toThrow("invalid snapshot revision");
    expect(() =>
      prepare(
        authoritativeQuote(total, {
          quote_v2_catalog_version: "805-v2-base-2026-07",
        }),
      ),
    ).toThrow("quote catalog identity");
    expect(() =>
      prepare(authoritativeQuote(total), {
        ...design,
        current_v2_snapshot_id: "66666666-6666-4666-8666-666666666666",
      }),
    ).toThrow("exactly one current snapshot");
    expect(() =>
      prepare(authoritativeQuote(total), design, {
        ...storedSnapshot,
        design_id: "design-v2-b",
      }),
    ).toThrow("current snapshot identity is inconsistent");
    expect(() =>
      prepare(authoritativeQuote(total), design, {
        ...storedSnapshot,
        retail_total: total + 0.01,
      }),
    ).toThrow("retail snapshot does not match authoritative repricing");
    expect(() =>
      prepare(authoritativeQuote(total), design, {
        ...storedSnapshot,
        retail_total: undefined as unknown as number,
      }),
    ).toThrow("snapshot retail total is missing");
    expect(() =>
      prepare(authoritativeQuote(total, { total_amount: undefined })),
    ).toThrow("Stored quote total is missing");
  });

  it("loads only selected designs and customer-safe snapshot columns from the database", async () => {
    const { line, design, storedSnapshot, total } = authoritativeRollerFixture();
    const quote = authoritativeQuote(total);
    const { client, selects } = persistedV2Supabase({
      sales_quotes: [quote],
      sales_quote_line_items: [{ ...line }],
      sales_quote_designs: [
        design,
        { ...design, id: "design-v2-b", variant: "B", unit_price: 99_999 },
      ],
      sales_quote_v2_price_snapshots: [
        {
          ...storedSnapshot,
          internal_landed_cost_total: 1_054,
          internal_cost_snapshot: { landedCostTotal: 1_054, secret: "cost-secret" },
        },
      ],
    });

    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-08-01T07:00:00.000Z"));
    let payload: Awaited<ReturnType<typeof prepareV2CustomerSendPayloadFromDatabase>>;
    try {
      payload = await prepareV2CustomerSendPayloadFromDatabase(client, quote);
    } finally {
      vi.useRealTimers();
    }
    expect(payload.total).toBe(total);
    expect(payload.lines.map((entry) => entry.selectedDesignId)).toEqual([
      "design-v2-a",
    ]);

    const snapshotSelect = selects.find(
      (entry) => entry.table === "sales_quote_v2_price_snapshots",
    );
    expect(snapshotSelect?.columns).toContain("retail_snapshot");
    expect(snapshotSelect?.columns).not.toMatch(/internal|cost/i);
    const serialized = JSON.stringify(payload);
    expect(serialized).not.toContain("cost-secret");
    expect(serialized).not.toMatch(/dealer_cost|freight_cost|internalCost|margin/);
  });

  it("fails closed when the quote revision changes during database preparation", async () => {
    const { line, design, storedSnapshot, total } = authoritativeRollerFixture();
    const initialQuote = authoritativeQuote(total);
    const { client } = persistedV2Supabase({
      sales_quotes: [
        authoritativeQuote(total, { quote_v2_revision: QUOTE_REVISION + 1 }),
      ],
      sales_quote_line_items: [{ ...line }],
      sales_quote_designs: [design],
      sales_quote_v2_price_snapshots: [storedSnapshot],
    });

    await expect(
      prepareV2CustomerSendPayloadFromDatabase(client, initialQuote),
    ).rejects.toThrow("quote changed while send preparation was running");
  });

  it("retains saved three-month terms through the final database quote reload", async () => {
    const { line, design, storedSnapshot, total } = authoritativeRollerFixture();
    const quote = authoritativeQuote(total, {
      installer_notes: JSON.stringify({ __adminControls: { paymentSchedule: "in_house_three_month_v1" } }),
    });
    const { client } = persistedV2Supabase({
      sales_quotes: [quote], sales_quote_line_items: [{ ...line }],
      sales_quote_designs: [design], sales_quote_v2_price_snapshots: [storedSnapshot],
    });
    const payload = await prepareV2CustomerSendPayloadFromDatabase(client, quote, { sendAsIs: true });
    expect(payload.paymentSchedule).toBe("in_house_three_month_v1");
    expect(payload.total).toBe(total);
    expect(payload.lines[0].price.total).toBe(storedSnapshot.retail_total);
  });
});

describe("saved snapshot delivery compatibility", () => {
 it("accepts legacy entered-dimension metadata while retaining its frozen customer price", () => {
  const f=authoritativeRollerFixture();
  Object.assign(f.storedSnapshot.retail_snapshot.retail,{matchedWidth:Number(f.line.width_whole),matchedHeight:Number(f.line.height_whole)});
  const p=prepareV2CustomerSendPayload({quote:authoritativeQuote(f.total),lineItems:[f.line],designs:[f.design],snapshots:[f.storedSnapshot],serverDate:'2026-08-01'});
  expect(p.total).toBe(f.total);
  expect(p.lines[0].price.matchedWidth).toBe(Number(f.line.width_whole));
 });
 it("allows a proven custom snapshot alongside standard catalog pricing", () => {
  const f=authoritativeRollerFixture();
  const line={...f.line,id:'custom-line',selected_design_id:'custom-design',sort_order:1};
  const design={...f.design,id:'custom-design',line_item_id:line.id,current_v2_snapshot_id:'custom-snapshot',quote_v2_priced_catalog_version:'custom-override-v1',options_json:{...f.design.options_json,fabric:'missing-custom-fabric'}};
  const snapshot={...f.storedSnapshot,id:'custom-snapshot',line_item_id:line.id,design_id:design.id,catalog_version:'custom-override-v1',retail_snapshot:{...f.storedSnapshot.retail_snapshot,catalogVersion:'custom-override-v1',retail:{...f.storedSnapshot.retail_snapshot.retail,ok:undefined,productId:undefined,programId:undefined,programName:undefined,matchedWidth:undefined,matchedHeight:undefined}},provenance_snapshot:{mode:'custom_override',internalOnly:true}};
  const input={quote:authoritativeQuote(f.total*2,{quote_v2_catalog_version:[QUOTE_V2_ROLLER_PREVIEW_VERSION,'custom-override-v1'].sort().join(',')}),lineItems:[f.line,line],designs:[f.design,design],snapshots:[f.storedSnapshot,snapshot],serverDate:'2026-08-01'};
  expect(prepareV2CustomerSendPayload(input).total).toBe(f.total*2);
  snapshot.provenance_snapshot.internalOnly=false;
  expect(()=>prepareV2CustomerSendPayload(input)).toThrow(/provenance/);
 });
});


describe("staff manual prices retaining a Norman catalog", () => {
  function manualFixture(unitPrice: number) {
    const fixture = authoritativeRollerFixture();
    const fingerprint = `sha256:${"b".repeat(64)}`;
    const total = unitPrice * fixture.line.quantity;
    // The production RPC deliberately preserves the catalog and old embedded
    // options snapshot while pointing the design at a new immutable override.
    const design = {
      ...fixture.design,
      unit_price: unitPrice,
      quote_v2_price_status: "authoritative" as NonNullable<SalesQuoteDesign["quote_v2_price_status"]>,
      quote_v2_selection_fingerprint: fingerprint,
      options_json: {
        ...fixture.design.options_json,
        manual_price_override: true,
        manual_merchandise_unit_price: unitPrice,
        manual_customer_charge_policy: "blind-shade-install-ship-v1",
      },
    };
    const snapshot = {
      ...fixture.storedSnapshot,
      selection_fingerprint: fingerprint,
      retail_total: total,
      retail_snapshot: {
        ...fixture.storedSnapshot.retail_snapshot,
        selectionFingerprint: fingerprint,
        retail: {
          ...fixture.storedSnapshot.retail_snapshot.retail,
          base: unitPrice,
          unitPrice,
          total,
          surchargeLines: [],
          discountPercent: 0,
          discountAmount: 0,
          onceTotal: 0,
        },
      },
      provenance_snapshot: {
        mode: "custom_override",
        internalOnly: true,
        manualLinePrice: true,
        costResolution: "preserved_snapshot",
        originalSnapshotId: "original-grid-snapshot",
      },
    };
    return {
      quote: authoritativeQuote(total),
      lineItems: [fixture.line], designs: [design], snapshots: [snapshot],
      serverDate: "2026-08-01",
    };
  }

  it.each([0, 1002, 1048.25])("preserves an explicit $%s price through customer preparation", (price) => {
    const input = manualFixture(price);
    const before = structuredClone(input);
    const payload = prepareV2CustomerSendPayload(input);
    expect(payload.lines[0].price.unitPrice).toBe(price);
    expect(payload.total).toBe(price * 2);
    expect(payload.lines[0].configuration).toBeDefined();
    expect(JSON.stringify(payload)).not.toMatch(/dealer_cost|internalCost|manual_customer|costResolution/);
    expect(input).toEqual(before);
  });

  it.each([false, true])("uses the saved half-cent discount without accepting a penny of drift, sendAsIs=%s", (sendAsIs) => {
    const input = manualFixture(1426.05);
    input.lineItems[0].quantity = 1;
    input.snapshots[0].retail_total = 1426.05;
    Object.assign(input.snapshots[0].retail_snapshot.retail, { quantity: 1, total: 1426.05 });
    const quote = authoritativeQuote(1283.44, {
      installer_notes: JSON.stringify({ __adminControls: { showDiscount: true, discountPercent: 10 } }),
    });
    const before = structuredClone(input);
    const payload = prepareV2CustomerSendPayload({ ...input, quote, sendAsIs });
    expect(payload.total).toBe(1283.44);
    expect(payload.lines[0].price.total).toBe(1426.05);
    expect(input).toEqual(before);
    expect(() => prepareV2CustomerSendPayload({
      ...input, quote: { ...quote, total_amount: 1283.45 }, sendAsIs,
    })).toThrow("stored quote total does not match");
  });

  it.each([false, true])("requires a saved custom divider height even for a manual price, sendAsIs=%s", (sendAsIs) => {
    const input = manualFixture(498.31);
    const selection = input.designs[0].quote_v2_selection as unknown as { configuration: Record<string, unknown> };
    Object.assign(selection.configuration, { divider_rail: "Yes", divider_rail_location: "Custom", divider_rail_count: 1 });
    expect(() => prepareV2CustomerSendPayload({ ...input, sendAsIs })).toThrow(/Living Room.*custom divider-rail height/);
    selection.configuration.divider_rail_height = "32.625";
    const payload = prepareV2CustomerSendPayload({ ...input, sendAsIs });
    expect(payload.lines[0].configuration.selections.divider_rail_height).toBe("32.625");
    expect(payload.total).toBe(996.62);
  });

  it("requires a valid position for each custom rail and permits the saved positions", () => {
    const input = manualFixture(498.31);
    const selection = input.designs[0].quote_v2_selection as unknown as { configuration: Record<string, unknown> };
    Object.assign(selection.configuration, { divider_rail: "Yes", divider_rail_location_mode: "custom", divider_rail_count: 2 });
    for (const positions of [[], [32.625], [32.625, null], [32.625, 0]]) {
      selection.configuration.divider_rail_positions_inches = positions;
      expect(() => prepareV2CustomerSendPayload({ ...input, sendAsIs: true })).toThrow(/custom divider-rail height/);
    }
    selection.configuration.divider_rail_positions_inches = [32.625, 54];
    const payload = prepareV2CustomerSendPayload({ ...input, sendAsIs: true });
    expect(payload.lines[0].configuration.selections.divider_rail_positions_inches).toEqual([32.625, 54]);
    selection.configuration.divider_rail = "No";
    delete selection.configuration.divider_rail_positions_inches;
    expect(prepareV2CustomerSendPayload(input).total).toBe(996.62);
  });

  it.each([[false, false], [true, false], [false, true], [true, true]])("sends a manual line with no catalog selection, sendAsIs=%s mixed=%s", (sendAsIs, mixed) => {
    const input: Parameters<typeof prepareV2CustomerSendPayload>[0] = manualFixture(123.45);
    input.quote.quote_v2_catalog_version = "custom-override-v1";
    const design = input.designs[0];
    delete design.quote_v2_selection;
    design.quote_v2_priced_catalog_version = "custom-override-v1";
    design.options_json = { manual_price_override: true } as typeof design.options_json;
    input.lineItems[0].product_type = "Custom treatment";
    design.product_type = "Custom treatment";
    const snapshot = input.snapshots[0];
    snapshot.catalog_version = "custom-override-v1";
    const retailSnapshot = snapshot.retail_snapshot as { catalogVersion: string; retail: Record<string, unknown> };
    retailSnapshot.catalogVersion = "custom-override-v1";
    for (const key of ["ok", "productId", "programId", "programName", "matchedWidth", "matchedHeight"]) {
      delete retailSnapshot.retail[key];
    }
    let expected = 246.9;
    if (mixed) {
      const automatic = authoritativeRollerFixture();
      const line = { ...automatic.line, id: "automatic-line", selected_design_id: "automatic-design", sort_order: 1 };
      const design = { ...automatic.design, id: "automatic-design", line_item_id: line.id, current_v2_snapshot_id: "automatic-snapshot" };
      input.lineItems.push(line); input.designs.push(design);
      input.snapshots.push({ ...automatic.storedSnapshot, id: "automatic-snapshot", line_item_id: line.id, design_id: design.id });
      expected += automatic.total;
      input.quote.total_amount = expected;
      input.quote.quote_v2_catalog_version = [QUOTE_V2_ROLLER_PREVIEW_VERSION, "custom-override-v1"].sort().join(",");
    }
    const payload = prepareV2CustomerSendPayload({ ...input, sendAsIs });
    expect(payload.total).toBe(expected);
    expect(payload.lines[0].productType).toBe("Custom treatment");
    expect(payload.lines[0].configuration.manufacturerId).toBe("Norman");
  });

  it("does not treat an editable manual flag as immutable authorization", () => {
    const input = manualFixture(1002);
    input.snapshots[0].provenance_snapshot.internalOnly = false;
    expect(() => prepareV2CustomerSendPayload(input)).toThrow(/stale|authoritative/);
  });

  it("requires explicit manual-line provenance when the catalog is preserved", () => {
    const input = manualFixture(1002);
    input.snapshots[0].provenance_snapshot.manualLinePrice = false;
    expect(() => prepareV2CustomerSendPayload(input)).toThrow(/stale|authoritative/);
  });

  it.each(["unit", "quantity", "total", "status", "fingerprint"])("rejects a changed %s after the override snapshot was saved", (field) => {
    const input = manualFixture(1002);
    if (field === "unit") input.designs[0].unit_price = 1003;
    if (field === "quantity") input.lineItems[0].quantity = 3;
    if (field === "total") input.quote.total_amount = 2005;
    if (field === "status") input.designs[0].quote_v2_price_status = "stale";
    if (field === "fingerprint") input.designs[0].quote_v2_selection_fingerprint = "changed";
    expect(() => prepareV2CustomerSendPayload(input)).toThrow();
  });

  it("still rejects a stale automatic line alongside a valid manual override", () => {
    const input = manualFixture(1002);
    const automatic = authoritativeRollerFixture();
    const line = { ...automatic.line, id: "automatic-line", selected_design_id: "automatic-design" };
    const design = { ...automatic.design, id: "automatic-design", line_item_id: line.id, current_v2_snapshot_id: "automatic-snapshot" };
    const snapshot = { ...automatic.storedSnapshot, id: "automatic-snapshot", line_item_id: line.id, design_id: design.id };
    line.width_whole = 37;
    expect(() => prepareV2CustomerSendPayload({
      ...input, quote: authoritativeQuote(2004 + automatic.total),
      lineItems: [...input.lineItems, line], designs: [...input.designs, design],
      snapshots: [...input.snapshots, snapshot],
    })).toThrow(/stale|authoritative/);
  });
});

describe("older Norman shutter snapshot area metadata", () => {
  it("accepts omitted optional area fields only while every price and selection still agrees", () => {
    const line = { ...rollerLine(), product_type: "Shutters", width_whole: 22, height_whole: 46 };
    const original: SalesQuoteDesign = {
      ...unpricedRollerDesign(), product_type: "Shutters", material: "Normandy Stained",
      fabric: null, valance: null, lift_system: null, shade_type: null,
      mount_type: "Outside Mount", tilt_type: "Standard Tilt", louver_size: '3 1/2"',
      hinge_color: "Antique Brass", panel_config: "L",
      options_json: {
        quote_v2_backend: true, quote_lab_product_id: "norman_shutters",
        quote_lab_program_id: "normandy_stained", color: "229 - Rich Walnut",
        size_type: "F - Frame to Frame", frame_type: "Beaded L Frame", split_tilt: "No",
        stile_join: "Butt", stile_width: '2"', stile_profile: "Beaded", surcharges: [],
      },
    };
    const { prepared } = prepareSalesQuoteV2PricingBatch({ lines: [line], selectedDesigns: [original], serverDate: "2026-09-22" });
    const priced = prepared[0].rpcResult;
    expect(priced.priceStatus).toBe("authoritative");
    const snapshot = structuredClone(priced.authoritativeSnapshot) as ReturnType<typeof createImmutablePriceSnapshot>;
    delete snapshot.retail.sqft;
    delete snapshot.retail.billableSqft;
    const design = { ...original, unit_price: 368,
      quote_v2_selection: priced.selection as unknown as Record<string, unknown>,
      quote_v2_price_status: "authoritative" as const, quote_v2_selection_fingerprint: String(priced.selectionFingerprint),
      quote_v2_priced_catalog_version: String(priced.catalogVersion), current_v2_snapshot_id: SNAPSHOT_ID };
    const input = { quote: authoritativeQuote(736, { quote_v2_catalog_version: priced.catalogVersion }),
      lineItems: [line], designs: [design], serverDate: "2026-09-22", snapshots: [{
        id: SNAPSHOT_ID, quote_id: line.quote_id, line_item_id: line.id, design_id: design.id,
        quote_revision: QUOTE_REVISION, selection_fingerprint: priced.selectionFingerprint,
        catalog_version: priced.catalogVersion, retail_total: 736, retail_snapshot: snapshot,
      }] };
    expect(prepareV2CustomerSendPayload(input).total).toBe(736);
    // A saved quote remains sendable tomorrow, with today's rules still checked.
    expect(prepareV2CustomerSendPayload({ ...input, serverDate: "2026-09-23" }).total).toBe(736);
    expect(() => prepareV2CustomerSendPayload({ ...input, serverDate: "2026-09-23",
      lineItems: [{ ...line, width_whole: 23 }],
    })).toThrow(/stale|changed|authoritative/);
    snapshot.retail.billableSqft = 999;
    expect(() => prepareV2CustomerSendPayload(input)).toThrow(/retail snapshot/);
  });
});
