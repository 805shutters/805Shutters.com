import { describe, expect, it } from "vitest";
import { parseSalesQuoteV2StructureBody } from "@/lib/crm/sales-quote-v2-structure";
import { quoterFrontDoorDb, type QuoterDb } from "@/lib/crm/quoter-service-auth";
import { calculateCustomerCharges } from "@/lib/quote/customer-charges";
import {
  isQuoteBuildShippingRpc,
  parseQuoteBuildV1,
  priceQuoteBuildShipping,
  quoteBuildShadeShippingError,
  quoteBuildShippingLineId,
  quoteBuildTotals,
  restoreQuoteBuildShipping,
  shippingStructureOperations,
  writeQuoteBuildShipping,
  type QuoteBuildDb,
  type QuoteBuildShipping,
} from "./quote-build-v1";

const QUOTE_ID = "11111111-1111-4111-8111-111111111111";
const ACTOR_ID = "55555555-5555-4555-8555-555555555555";

function onyxLines() {
  return [
    { productType: "Shutters", manufacturer: "Onyx", merchandise: "400.00" },
    { productType: "Shutters", manufacturer: "Onyx", merchandise: "250.00" },
  ];
}

function shipping(amount: string, manufacturer: string, lineCount: number): QuoteBuildShipping {
  return parseQuoteBuildV1({
    lines: Array.from({ length: lineCount }, () => ({ productType: "Shutters", manufacturer })),
    shipping: { amount, manufacturer, basis: "per_line", lineCount },
  }).shipping!;
}

describe("quote-build-v1 shutter shipping", () => {
  it("adds the quoter's $20 Onyx shipping once for two lines", () => {
    const build = parseQuoteBuildV1({
      schema: "quote-build-v1",
      lines: onyxLines(),
      shipping: { amount: "20.00", manufacturer: "Onyx", basis: "per_line", lineCount: 2 },
    });
    expect(quoteBuildShadeShippingError(build, { manufacturer: "Onyx", category: "Shutters" })).toBeNull();
    expect(quoteBuildTotals(build, QUOTE_ID)).toMatchObject({
      merchandise: "650.00",
      installation: "0.00",
      shadeShipping: "0.00",
      shutterShipping: "20.00",
      total: "670.00",
      shippingLine: {
        productType: "Shipping",
        amount: "20.00",
        manufacturer: "Onyx",
        basis: "per_line",
        lineCount: 2,
        lineId: quoteBuildShippingLineId(QUOTE_ID),
      },
    });
  });

  it("adds the quoter's $25 Norman shipping on one line", () => {
    const build = parseQuoteBuildV1({
      lines: [{ productType: "Shutters", manufacturer: "Norman", merchandise: "500.00" }],
      shipping: { amount: "25.00", manufacturer: "Norman", basis: "per_line", lineCount: 1 },
    });
    expect(quoteBuildTotals(build)).toMatchObject({
      merchandise: "500.00",
      shutterShipping: "25.00",
      shadeShipping: "0.00",
      total: "525.00",
      shippingLine: { amount: "25.00", manufacturer: "Norman", lineCount: 1 },
    });
  });

  it("leaves a payload without shipping unchanged", () => {
    const build = parseQuoteBuildV1({
      customerName: "New Person",
      lines: onyxLines(),
    });
    expect(build.shipping).toBeNull();
    expect(build.schema).toBeNull();
    expect(quoteBuildTotals(build)).toEqual({
      merchandise: "650.00",
      installation: "0.00",
      shadeShipping: "0.00",
      shutterShipping: "0.00",
      total: "650.00",
      shippingLine: null,
    });
  });

  it("keeps shade install and shipping automatic and rejects a shipping row", () => {
    const shade = parseQuoteBuildV1({
      lines: [{ productType: "Honeycomb Shades", manufacturer: "Norman", merchandise: "200.00", quantity: 1 }],
    });
    const charges = calculateCustomerCharges({
      product: "Honeycomb Shades",
      physicalUnitsPerWindow: 1,
      quantity: 1,
    });
    expect(charges).toMatchObject({ installationTotal: 25, shippingTotal: 14, total: 39 });
    expect(quoteBuildTotals(shade)).toMatchObject({
      merchandise: "200.00",
      installation: "25.00",
      shadeShipping: "14.00",
      shutterShipping: "0.00",
      total: "239.00",
      shippingLine: null,
    });
    const withRow = parseQuoteBuildV1({
      lines: shade.lines.map((line) => ({ ...line, merchandise: "200.00" })),
      shipping: { amount: "14.00", manufacturer: "Norman", basis: "per_line", lineCount: 1 },
    });
    expect(quoteBuildShadeShippingError(withRow, { manufacturer: "Norman", category: "roller" }))
      .toMatch(/\$25 installation and \$14 shipping/);
    expect(() => quoteBuildTotals(withRow)).toThrow(/quote-build-v1 does not accept a shipping row/);
  });

  it("records the sent amount and refuses a negative or oversized shipping row", () => {
    expect(shipping("20.00", "Onyx", 2).amountCents).toBe(2000);
    expect(shipping("25.00", "Norman", 1).amountCents).toBe(2500);
    expect(shipping("0.00", "Onyx", 1).amount).toBe("0.00");
    expect(shipping("2000.00", "Onyx", 1).amount).toBe("2000.00");
    expect(() => shipping("-1.00", "Onyx", 1)).toThrow(/non-negative/);
    expect(() => parseQuoteBuildV1({
      shipping: { amount: "2000.01", manufacturer: "Onyx", basis: "per_line", lineCount: 1 },
    })).toThrow(/maximum/);
    expect(() => parseQuoteBuildV1({
      lines: onyxLines(),
      shipping: { amount: "20.00", manufacturer: "Onyx", basis: "per_line", lineCount: 1 },
    })).toThrow(/lineCount must match/);
  });

  it("writes one shipping line and puts that amount back on the quote total", async () => {
    const calls: Array<{ fn: string; args: Record<string, unknown> }> = [];
    const db: QuoteBuildDb = {
      async rpc(fn, args) {
        calls.push({ fn, args });
        if (fn === "mutate_quote_v2_structure") {
          return { data: { revision: 2, quoteV2Status: "stale" }, error: null };
        }
        return { data: { revision: 3, quoteStatus: "blocked", unitPrice: args.p_unit_price }, error: null };
      },
      from() {
        return {
          select() {
            return {
              eq() {
                return {
                  async limit() {
                    return {
                      data: [{ front_door_readback: { shipping: shipping("20.00", "Onyx", 2) } }],
                      error: null,
                    };
                  },
                };
              },
            };
          },
        };
      },
    };
    const written = await writeQuoteBuildShipping(db, {
      quoteId: QUOTE_ID,
      actorId: ACTOR_ID,
      shipping: shipping("20.00", "Onyx", 2),
    });
    expect(written).toMatchObject({ revision: 3, quoteV2Status: "blocked" });
    expect(calls[0]?.fn).toBe("mutate_quote_v2_structure");
    expect(calls[0]?.args.p_operations).toHaveLength(2);
    expect(calls[1]?.args).toMatchObject({ p_unit_price: 20, p_variant: "A", p_expected_revision: 2 });
    parseSalesQuoteV2StructureBody({
      expectedRevision: 1,
      idempotencyKey: calls[0]?.args.p_idempotency_key,
      operations: calls[0]?.args.p_operations,
    });
    const restored = await restoreQuoteBuildShipping(db, {
      quoteId: QUOTE_ID,
      actorId: ACTOR_ID,
      revision: 4,
    });
    expect(restored?.revision).toBe(3);
    expect(calls[2]?.fn).toBe("set_sales_quote_line_price");
    expect(calls[2]?.args.p_expected_revision).toBe(4);
    expect(calls.filter((call) => call.fn === "set_sales_quote_line_price").map((call) => call.args.p_unit_price)).toEqual([20, 20]);
  });

  it("lets the Quote Builder price only its shipping line", async () => {
    const innerCalls: string[] = [];
    const inner: QuoterDb = {
      async rpc(fn) {
        innerCalls.push(fn);
        return { data: { revision: 2, quoteStatus: "blocked" }, error: null };
      },
      from() {
        throw new Error("no table read");
      },
    };
    const db = quoterFrontDoorDb(inner, ACTOR_ID);
    const row = shipping("25.00", "Norman", 1);
    const operations = shippingStructureOperations(QUOTE_ID, row);
    await expect(db.rpc("mutate_quote_v2_structure", {
      p_quote_id: QUOTE_ID,
      p_actor_id: ACTOR_ID,
      p_expected_revision: 1,
      p_idempotency_key: `qbship.${QUOTE_ID.replace(/-/g, "")}`,
      p_operations: operations,
    })).resolves.toMatchObject({ error: null });
    await priceQuoteBuildShipping(db, {
      quoteId: QUOTE_ID,
      actorId: ACTOR_ID,
      expectedRevision: 2,
      shipping: row,
    });
    expect(innerCalls).toEqual(["mutate_quote_v2_structure", "set_sales_quote_line_price"]);
    expect(isQuoteBuildShippingRpc("mutate_quote_v2_structure", {
      p_quote_id: QUOTE_ID,
      p_actor_id: ACTOR_ID,
      p_expected_revision: 1,
      p_idempotency_key: `qbship.${QUOTE_ID.replace(/-/g, "")}`,
      p_operations: [{ type: "line.create", lineItemId: quoteBuildShippingLineId(QUOTE_ID), patch: { productType: "Shutters" } }],
    }, ACTOR_ID)).toBe(false);
    await expect(db.rpc("mutate_quote_v2_structure", {
      p_quote_id: QUOTE_ID,
      p_actor_id: ACTOR_ID,
      p_expected_revision: 1,
      p_idempotency_key: "product-lines",
      p_operations: operations,
    })).rejects.toMatchObject({ status: 403 });
  });
});
