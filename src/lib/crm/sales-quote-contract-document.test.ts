import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { CustomerContractDocument } from "@/app/quote/[token]/CustomerContractDocument";
import type { SalesQuoteDesign, SalesQuoteLineItem } from "@mts/types/quote";
import {
  SalesQuoteContractUnavailable,
  asSalesQuoteReadDb,
  loadSalesQuoteContractDocument,
  projectSalesQuoteContract,
  type SalesQuoteReadQuery,
} from "./sales-quote-contract-document";

vi.mock("next/image", () => ({
  default: (props: { alt?: string; src?: string }) => createElement("img", { alt: props.alt || "", src: props.src || "" }),
}));

vi.mock("next/link", () => ({
  default: (props: { href?: string; children?: ReactNode }) => createElement("a", { href: props.href }, props.children),
}));

const QUOTE_ID = "142b0224-917d-4add-8eb1-d4dd9b57b839";

function line(): SalesQuoteLineItem {
  return {
    id: "line-1",
    quote_id: QUOTE_ID,
    room_name: "Kitchen",
    product_type: "Roller Shades",
    width_whole: 36,
    width_fraction: "0",
    height_whole: 48,
    height_fraction: "0",
    quantity: 1,
    sort_order: 1,
    selected_design_id: "design-1",
    created_at: "2026-11-01T00:00:00Z",
  };
}

function design(): SalesQuoteDesign & { customer_notes?: string } {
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
    customer_notes: "Use the existing valance",
    options_json: {
      customer_note: "Match the kitchen trim",
      discount_percent: 10,
      line_ref: "L1",
      live_record_path: "live/805-935A.json",
      bracket: "Top Mount Bracket",
      hem_bar: "Fabric-Wrapped",
      fabric_color_code: "F2176",
      fabric_color_name: "Silverstone",
      internal_spec_v1: { control_side: "Left", secret: "do-not-print" },
    },
    created_at: "2026-11-01T00:00:00Z",
  };
}

describe("sales quote customer contract projection", () => {
  it("hides internal fields and staff notes, and prints the customer note", () => {
    const quote = projectSalesQuoteContract({
      id: QUOTE_ID,
      quote_number: "805-935",
      quote_letter: "A",
      status: "draft",
      customer_name: "Draft Customer",
    }, [line()], [design()]);
    const shown = quote.lines[0]?.options.join("\n") || "";
    expect(quote.status).toBe("draft");
    expect(quote.quoteNumber).toBe("805-935 A");
    expect(quote.total).toBe(498);
    expect(shown).toContain("Use the existing valance");
    expect(shown).toContain("Discount: 10%");
    expect(shown).toContain("Fabric Color: F2176 - Silverstone");
    for (const leaked of ["staff routing", "Line Ref", "L1", "live/805-935A", "Top Mount Bracket", "Fabric-Wrapped", "do-not-print", "Match the kitchen trim"]) {
      expect(shown).not.toContain(leaked);
    }
  });

  it("renders the customer contract document without staff controls or internal fields", () => {
    const quote = projectSalesQuoteContract({
      id: QUOTE_ID,
      quote_number: "805-935",
      quote_letter: "A",
      status: "draft",
      customer_name: "Draft Customer",
    }, [line()], [design()]);
    const html = renderToStaticMarkup(createElement(CustomerContractDocument, {
      quote,
      embedded: true,
      previewOnly: true,
    }));
    expect(html).toContain("customer-contract-print-root");
    expect(html).toContain("Use the existing valance");
    expect(html).toContain("805-935 A");
    expect(html).toContain("Kitchen");
    for (const leaked of ["staff routing", "do-not-print", "Delete line", "Edit price", "Mark as sold", "Top Mount Bracket"]) {
      expect(html).not.toContain(leaked);
    }
  });

  it("reads with select only and refuses any other table", async () => {
    const calls: string[] = [];
    const db = {
      from(table: string) {
        calls.push(`from:${table}`);
        return {
          select() {
            calls.push(`select:${table}`);
            const query = {
              eq() { return query; },
              is() { return query; },
              in() { return query; },
              order() { return query; },
              maybeSingle: async () => ({ data: { id: QUOTE_ID, quote_number: "805-935", status: "draft" }, error: null }),
              then(resolve: (value: { data: unknown; error: null }) => unknown) {
                return Promise.resolve({ data: [], error: null }).then(resolve);
              },
            };
            return query as unknown as SalesQuoteReadQuery;
          },
          insert() { calls.push("insert"); throw new Error("insert"); },
          update() { calls.push("update"); throw new Error("update"); },
          delete() { calls.push("delete"); throw new Error("delete"); },
        };
      },
    };
    const quote = await loadSalesQuoteContractDocument(asSalesQuoteReadDb(db), QUOTE_ID);
    expect(quote?.id).toBe(QUOTE_ID);
    expect(calls).toEqual([
      "from:sales_quotes",
      "select:sales_quotes",
      "from:sales_quote_line_items",
      "select:sales_quote_line_items",
    ]);
    expect(calls.some((call) => /insert|update|delete|upsert|rpc/.test(call))).toBe(false);
    expect(() => asSalesQuoteReadDb(db).from("crm_activity")).toThrow(SalesQuoteContractUnavailable);
  });
});
