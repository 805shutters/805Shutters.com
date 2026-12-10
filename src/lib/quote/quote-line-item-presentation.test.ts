import { describe, expect, it } from "vitest";
import { quoteSpecificationGroups } from "./quote-line-item-presentation";

describe("quote line item specifications", () => {
  it("groups selections without dropping unknown options or notes", () => {
    const groups = quoteSpecificationGroups("", [
      "Fabric: C4420T - Natural Tan RD", "Fabric Color: C4420T - Natural Tan RD",
      "Rail Color: Default", "Light Control: Room Darkening", "Lift System: Cordless TDBU",
      "Mount Type: Outside Mount", 'Cell Size: 3/8" Single Cell', "Shade Type: Single",
      "Special bracket: Customer-selected extended bracket", "Notes: Keep existing trim",
    ]);
    expect(groups.map((g) => g.title)).toEqual(["Fabric & finish", "Operation", "Construction", "Additional details"]);
    const details = groups.flatMap((g) => g.details);
    expect(details.filter((d) => d.value === "C4420T - Natural Tan RD")).toHaveLength(1);
    expect(details).toContainEqual({ label: "Special bracket", value: "Customer-selected extended bracket" });
    expect(details).toContainEqual({ label: "Notes", value: "Keep existing trim" });
    expect(details).toHaveLength(9);
  });

  it("keeps different fabric and color selections and manufacturer privacy", () => {
    const details = quoteSpecificationGroups("", ["Fabric: Linen", "Fabric Color: Natural Tan", "Manufacturer: Norman", "pricing grid width: 40"])
      .flatMap((g) => g.details);
    expect(details).toEqual([{ label: "Fabric", value: "Linen" }, { label: "Fabric Color", value: "Natural Tan" }]);
  });

  it("drops the catch-all group and flags for customers and keeps both for staff", () => {
    const flags = "COST_BASIS: GRID_SHEET, MARGIN: 2.5 by mike, PORTAL_CHECK: motor min width at 28in not confirmed";
    const options = [
      "Fabric: Desert Beige", "Lift System: Motorized", "Mount Type: Inside Mount",
      `Flags: ${flags}`, "Billable Sqft: 16.23", "T Post: 0", "Configuration: LR",
      "Special bracket: Customer-selected extended bracket", "Notes: Keep existing trim",
    ];
    const customer = quoteSpecificationGroups("", options, "customer");
    expect(customer.map((group) => group.title)).not.toContain("Additional details");
    expect(customer.flatMap((group) => group.details).map((detail) => `${detail.label}: ${detail.value}`).join("\n"))
      .not.toMatch(/Flags|COST_BASIS|GRID_SHEET|PORTAL_CHECK|Billable|16\.23|T Post|Configuration|Special bracket/);
    expect(customer.flatMap((group) => group.details)).toContainEqual({ label: "Notes", value: "Keep existing trim" });
    expect(customer.flatMap((group) => group.details)).toContainEqual({ label: "Fabric", value: "Desert Beige" });
    const staff = quoteSpecificationGroups("", options);
    expect(staff.map((group) => group.title)).toContain("Additional details");
    expect(staff.flatMap((group) => group.details).map((detail) => detail.value).join(" ")).toContain("COST_BASIS");
    expect(staff.flatMap((group) => group.details)).toContainEqual({ label: "Special bracket", value: "Customer-selected extended bracket" });
  });

  it("removes the temporary-shade detail only when the included footer can represent it", () => {
    const selected = quoteSpecificationGroups("", ["Complementary temporary paper shade: Free"]);
    expect(selected).toEqual([]);
    const conflicting = quoteSpecificationGroups("", ["Temporary Shade: Yes", "Temporary Shade: No"]);
    expect(conflicting.flatMap((g) => g.details)).toContainEqual({ label: "Temporary Shade", value: "Yes" });
  });
});
