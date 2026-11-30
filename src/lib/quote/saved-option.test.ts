import { describe, expect, it } from "vitest";
import { orderManifestLinesFromSignedContract } from "@/lib/crm/vendor-orders/manufacturer-order-artifacts";
import { onyxLinesFromSignedContract } from "@/lib/crm/vendor-orders/onyx-order-packet";
import { detectOrderFormManufacturer } from "@/lib/crm/vendor-orders/manufacturer-order-form-registry";
import type { CrmQuoteWithItems } from "@/lib/crm/types";
import { readSavedOption, savedOptionRecord } from "./saved-option";

function signedQuote(productId: string, optionsJson: Record<string, unknown>, details: Record<string, string> = {}): CrmQuoteWithItems {
  return {
    meta: {},
    lineItems: [{
      id: "line-1",
      selected_design_id: "design-1",
      room: "Kitchen",
      width_in: 36,
      height_in: 60,
      quantity: 1,
      notes: "",
      designs: [{
        id: "design-1",
        product_id: productId,
        program_id: null,
        fabric: "Charlotte",
        details,
        surcharges: [],
        motorization: [],
        price_breakdown: { optionsJson },
        price_status: "ok",
        unit_price: 1,
        wholesale_unit_price: null,
      }],
    }],
  } as unknown as CrmQuoteWithItems;
}

describe("internal_spec_v1 order fallback", () => {
  it("reads a moved key and lets an explicit top-level value win", () => {
    const options = {
      hem_bar: "Plain",
      internal_spec_v1: { hem_bar: "Fabric-Wrapped", bracket: "Top Mount Bracket", control_side: "Left" },
    };
    expect(readSavedOption(options, "hem_bar")).toBe("Plain");
    expect(readSavedOption(options, "bracket")).toBe("Top Mount Bracket");
    expect(readSavedOption({ internal_spec_v1: { hem_bar: "" } }, "hem_bar")).toBe("");
    expect(readSavedOption({ hem_bar: "", internal_spec_v1: { hem_bar: "Fabric-Wrapped" } }, "hem_bar")).toBe("");
    expect(savedOptionRecord(options)).toMatchObject({
      hem_bar: "Plain",
      bracket: "Top Mount Bracket",
      control_side: "Left",
    });
    expect(savedOptionRecord(options)).not.toHaveProperty("internal_spec_v1");
  });

  it("projects moved manufacturer specs into signed-contract order manifests", () => {
    const lines = orderManifestLinesFromSignedContract(signedQuote("roller", {
      roller_application: "Single Shade",
      internal_spec_v1: { hem_bar: "Fabric-Wrapped", bracket: "Top Mount Bracket", charging_port_socket: "Bottom" },
    }));
    expect(lines.map((line) => line.values.details)).toMatchObject([{
      roller_application: "Single Shade",
      hem_bar: "Fabric-Wrapped",
      bracket: "Top Mount Bracket",
      charging_port_socket: "Bottom",
    }]);
    const overridden = orderManifestLinesFromSignedContract(signedQuote("roller", {
      hem_bar: "Plain",
      internal_spec_v1: { hem_bar: "Fabric-Wrapped" },
    }));
    expect(overridden.map((line) => line.values.details?.hem_bar)).toEqual(["Plain"]);
  });

  it("projects moved specs into Onyx packets and manufacturer form detection", () => {
    const lines = onyxLinesFromSignedContract(signedQuote("onyx_shutters", {
      internal_spec_v1: { bracket: "L Frame", catalog_manufacturer: "Onyx" },
    }, { supplier: "Onyx" }));
    expect(lines.map((line) => line.values.details)).toMatchObject([{ supplier: "Onyx", bracket: "L Frame", catalog_manufacturer: "Onyx" }]);
    expect(detectOrderFormManufacturer({
      product_id: "roller",
      options_json: { internal_spec_v1: { supplier: "Norman", hem_bar: "Plain" } },
    })).toBe("norman");
  });
});
