import { describe, expect, it } from "vitest";
import {
  PO_JOB_SEPARATOR,
  PO_SIDE_MARK_MAX_LENGTH,
  VENDOR_FIELD_POLICY,
  buildPoNumber,
  buildSideMark,
  deriveCustomerLastName,
  extractJobNumbers,
  parseCustomerName,
  poNumberForOutbound,
  poOrSideMarkMatchesJob,
  sideMarkForNewOrder,
  stripJobNumberToken,
} from "./po-side-mark";

describe("PO number and side mark builder", () => {
  it("joins the last name and the job number with one space", () => {
    expect(PO_JOB_SEPARATOR).toBe(" ");
    expect(buildPoNumber("John Kingi", "805-W1C")).toBe("Kingi 805-W1C");
    expect(buildPoNumber("John Kingi", "805-w1c")).toBe("Kingi 805-W1C");
    expect(buildPoNumber("John Kingi", " 805-W1C ")).toBe("Kingi 805-W1C");
    expect(buildSideMark("John Kingi")).toBe("Kingi, John");
  });

  it("keeps multi-word, hyphenated, and apostrophe surnames", () => {
    expect(buildPoNumber("Maria de la Cruz", "805-A1B")).toBe("de la Cruz 805-A1B");
    expect(buildSideMark("Maria de la Cruz")).toBe("de la Cruz, Maria");
    expect(buildPoNumber("Mary Anne Smith-Jones", "805-ZZ9")).toBe("Smith-Jones 805-ZZ9");
    expect(buildSideMark("Mary Anne Smith-Jones")).toBe("Smith-Jones, Mary Anne");
    expect(buildSideMark("Patrick O'Brien")).toBe("O'Brien, Patrick");
    expect(buildPoNumber("Patrick O'Brien", "805-A1B")).toBe("O'Brien 805-A1B");
    expect(buildSideMark("Vincent van Gogh")).toBe("van Gogh, Vincent");
    expect(buildSideMark("  John   DiCiacchio Jr.  ")).toBe("DiCiacchio, John");
    expect(buildSideMark("DiCiacchio, John Michael")).toBe("DiCiacchio, John Michael");
    expect(buildSideMark("John DiCiacchio, Jr.")).toBe("DiCiacchio, John");
  });

  it("uses the last name alone when there is no given name", () => {
    expect(buildSideMark("Kingi")).toBe("Kingi");
    expect(buildPoNumber("Kingi", "805-W1C")).toBe("Kingi 805-W1C");
    expect(buildSideMark("Madonna")).toBe("Madonna");
    expect(deriveCustomerLastName("Madonna")).toBeNull();
    expect(parseCustomerName("Kingi")).toMatchObject({ kind: "person", lastName: "Kingi", firstName: null });
  });

  it("uses the company name for the PO prefix and the side mark", () => {
    expect(buildPoNumber("ACME Shutters LLC", "805-A1B")).toBe("ACME Shutters LLC 805-A1B");
    expect(buildSideMark("ACME Shutters LLC")).toBe("ACME Shutters LLC");
    expect(buildSideMark("The Smith Group")).toBe("The Smith Group");
    expect(buildPoNumber("Smith & Sons", "805-A1B")).toBe("Smith & Sons 805-A1B");
    expect(buildSideMark("acme shutters llc")).toBe("Acme Shutters LLC");
    expect(deriveCustomerLastName("ACME LLC")).toBeNull();
  });

  it("falls back to the job number when the name is blank", () => {
    expect(buildPoNumber("   ", "805-A1B")).toBe("805-A1B");
    expect(buildPoNumber("", "805-0574")).toBe("805-0574");
    expect(buildSideMark("   ")).toBeNull();
    expect(buildPoNumber("John Kingi", "")).toBeNull();
  });

  it("collapses whitespace and title-cases an all-caps or all-lower name", () => {
    expect(buildSideMark("  JOHN   KINGI  ")).toBe("Kingi, John");
    expect(buildPoNumber("JOHN KINGI", "805-w1c")).toBe("Kingi 805-W1C");
    expect(buildSideMark("maria de la cruz")).toBe("de la Cruz, Maria");
    expect(buildSideMark("John DiCiacchio")).toBe("DiCiacchio, John");
    expect(buildSideMark("patrick o'brien")).toBe("O'Brien, Patrick");
  });

  it("strips control characters and keeps the job number when the PO is capped", () => {
    expect(buildSideMark("John\nKingi")).toBe("Kingi, John");
    const surname = `K${"a".repeat(240)}`;
    const po = buildPoNumber(`John ${surname}`, "805-W1C");
    expect(po).toHaveLength(PO_SIDE_MARK_MAX_LENGTH);
    expect(po?.endsWith(" 805-W1C")).toBe(true);
    expect(po?.includes(PO_JOB_SEPARATOR)).toBe(true);
    const side = buildSideMark(`${"B".repeat(40)} ${"C".repeat(250)}`);
    expect(side && side.length).toBeLessThanOrEqual(PO_SIDE_MARK_MAX_LENGTH);
  });

  it("documents that vendor payloads share the 200-character cap", () => {
    for (const vendor of ["Norman", "Onyx", "Sundance", "Lotus", "Polar"] as const) {
      expect(VENDOR_FIELD_POLICY[vendor]).toMatch(/200/);
    }
  });
});

describe("order values going forward", () => {
  it("rebuilds an old automatic side mark and keeps a typed one", () => {
    expect(sideMarkForNewOrder({ customerName: "Jane Customer", storedSideMark: "Customer 805-A1B" })).toBe("Customer, Jane");
    expect(sideMarkForNewOrder({ customerName: "Jane Customer" })).toBe("Customer, Jane");
    expect(sideMarkForNewOrder({ customerName: "Jane Customer", storedSideMark: "Office west" })).toBe("Office west");
    expect(sideMarkForNewOrder({
      customerName: "Jane Customer",
      storedSideMark: "Keep this",
      overridden: true,
    })).toBe("Keep this");
    expect(sideMarkForNewOrder({ customerName: "Jane Customer", storedSideMark: "Customer, Jane" })).toBe("Customer, Jane");
  });

  it("rebuilds a bare job-number PO and keeps a PO that already has a name", () => {
    expect(poNumberForOutbound({
      customerName: "CODEX TEST CUSTOMER",
      jobNumber: "805-0141",
      storedPoNumber: "805-0141",
    })).toBe("Customer 805-0141");
    expect(poNumberForOutbound({
      customerName: "John Kingi",
      jobNumber: "805-W1C",
      storedPoNumber: "Kingi 805-W1C",
    })).toBe("Kingi 805-W1C");
    expect(poNumberForOutbound({ customerName: "John Kingi", jobNumber: "805-W1C" })).toBe("Kingi 805-W1C");
  });
});

describe("job number matching", () => {
  it("matches the old PO, the old side mark, and the new PO by the job token", () => {
    expect(extractJobNumbers("805-W1C")).toEqual(["805-W1C"]);
    expect(extractJobNumbers("Kingi 805-W1C")).toEqual(["805-W1C"]);
    expect(extractJobNumbers("Kingi, John")).toEqual([]);
    expect(poOrSideMarkMatchesJob("805-W1C", "805-W1C")).toBe(true);
    expect(poOrSideMarkMatchesJob("Kingi 805-W1C", "805-w1c")).toBe(true);
    expect(poOrSideMarkMatchesJob("Kingi, John", "805-W1C")).toBe(false);
    expect(poOrSideMarkMatchesJob("805-257", "805-0257")).toBe(false);
    expect(poOrSideMarkMatchesJob("805-0257", "805-0257")).toBe(true);
    expect(poOrSideMarkMatchesJob("805-0161-FUTURE", "805-0161-FUTURE")).toBe(true);
    expect(extractJobNumbers("notes 805-A1B and also 805-B2C")).toEqual(["805-A1B", "805-B2C"]);
    expect(stripJobNumberToken("Kingi 805-W1C")).toBe("Kingi");
    expect(stripJobNumberToken("805-W1C")).toBe("");
  });
});
