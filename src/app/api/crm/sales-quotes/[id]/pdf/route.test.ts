import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { proxy } from "@/proxy";
import type { PublicQuote } from "@/lib/crm/public-quote";
import { DELETE, GET, HEAD, OPTIONS, PATCH, POST, PUT } from "./route";

const QUOTE_ID = "142b0224-917d-4add-8eb1-d4dd9b57b839";
const SECRET = "bot-pdf-secret";

const state = vi.hoisted(() => {
  const calls: string[] = [];
  const bag = {
    calls,
    available: true,
    quote: null as Record<string, unknown> | null,
    lines: [] as unknown[],
    designs: [] as unknown[],
    quoteError: null as { message: string } | null,
    rendered: null as PublicQuote | null,
    render: vi.fn(async (quote: PublicQuote) => {
      bag.rendered = quote;
      return Buffer.from("%PDF-1.4\nsales-quote\n");
    }),
  };
  return bag;
});

vi.mock("@/lib/supabase-server", () => ({
  getSupabaseServiceClient: () => (state.available ? client() : null),
}));

vi.mock("@/lib/crm/sales-quote-contract-pdf", async () => {
  const actual = await vi.importActual<typeof import("@/lib/crm/sales-quote-contract-pdf")>("@/lib/crm/sales-quote-contract-pdf");
  return { ...actual, renderSalesQuoteContractPdf: (quote: PublicQuote) => state.render(quote) };
});

function client() {
  return {
    from(table: string) {
      state.calls.push(`from:${table}`);
      return {
        select(columns: string) {
          state.calls.push(`select:${table}:${columns}`);
          const query = {
            eq(column: string) { state.calls.push(`eq:${column}`); return query; },
            is(column: string) { state.calls.push(`is:${column}`); return query; },
            in(column: string) { state.calls.push(`in:${column}`); return query; },
            order(column: string) { state.calls.push(`order:${column}`); return query; },
            maybeSingle: async () => ({
              data: table === "sales_quotes" ? state.quote : null,
              error: table === "sales_quotes" ? state.quoteError : null,
            }),
            then(resolve: (value: { data: unknown; error: null }) => unknown, reject?: (reason: unknown) => unknown) {
              const data = table === "sales_quote_line_items" ? state.lines : table === "sales_quote_designs" ? state.designs : null;
              return Promise.resolve({ data, error: null }).then(resolve, reject);
            },
          };
          return query;
        },
        insert() { state.calls.push("insert"); throw new Error("insert"); },
        update() { state.calls.push("update"); throw new Error("update"); },
        delete() { state.calls.push("delete"); throw new Error("delete"); },
        upsert() { state.calls.push("upsert"); throw new Error("upsert"); },
      };
    },
    rpc() { state.calls.push("rpc"); throw new Error("rpc"); },
  };
}

function call(id = QUOTE_ID, init?: { method?: string; token?: string | null; search?: string }) {
  const headers = new Headers();
  if (init?.token) headers.set("x-805-bot-token", init.token);
  return new NextRequest(`http://localhost/api/crm/sales-quotes/${id}/pdf/${init?.search || ""}`, { headers });
}

describe("GET /api/crm/sales-quotes/[id]/pdf", () => {
  beforeEach(() => {
    state.calls.length = 0;
    state.available = true;
    state.quote = null;
    state.lines = [];
    state.designs = [];
    state.quoteError = null;
    state.rendered = null;
    state.render.mockClear();
    vi.stubEnv("CRM_BOT_PDF_TOKEN", SECRET);
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("returns 405 for every method other than GET", async () => {
    for (const handler of [POST, PUT, PATCH, DELETE, HEAD, OPTIONS]) {
      const response = handler();
      expect(response.status).toBe(405);
      expect(response.headers.get("allow")).toBe("GET");
      expect(await response.text()).toBe("");
    }
    expect(state.calls).toEqual([]);
    expect(state.render).not.toHaveBeenCalled();
  });

  it("returns 503 when the token env is unset and 401 for a missing, wrong, or query-string token", async () => {
    vi.stubEnv("CRM_BOT_PDF_TOKEN", "");
    const unset = await GET(call(QUOTE_ID, { token: SECRET }), { params: Promise.resolve({ id: QUOTE_ID }) });
    expect(unset.status).toBe(503);
    expect(await unset.text()).toBe("");

    vi.stubEnv("CRM_BOT_PDF_TOKEN", SECRET);
    const missing = await GET(call(), { params: Promise.resolve({ id: QUOTE_ID }) });
    const wrong = await GET(call(QUOTE_ID, { token: "wrong-token" }), { params: Promise.resolve({ id: QUOTE_ID }) });
    const query = await GET(call(QUOTE_ID, { search: `?x-805-bot-token=${SECRET}` }), { params: Promise.resolve({ id: QUOTE_ID }) });
    expect(missing.status).toBe(401);
    expect(wrong.status).toBe(401);
    expect(query.status).toBe(401);
    expect(await missing.text()).toBe("");
    expect(state.calls).toEqual([]);
    expect(state.render).not.toHaveBeenCalled();
  });

  it("returns 400 for a non-UUID id and 404 for an unknown id", async () => {
    const bad = await GET(call("805-935", { token: SECRET }), { params: Promise.resolve({ id: "805-935" }) });
    expect(bad.status).toBe(400);
    expect(state.calls).toEqual([]);

    const missing = await GET(call(QUOTE_ID, { token: SECRET }), { params: Promise.resolve({ id: QUOTE_ID }) });
    expect(missing.status).toBe(404);
    expect(state.calls.some((callName) => callName.startsWith("select:"))).toBe(true);
    expect(state.calls.some((callName) => /insert|update|delete|upsert|rpc/.test(callName))).toBe(false);
    expect(state.render).not.toHaveBeenCalled();
  });

  it("returns the customer contract PDF using select only", async () => {
    state.quote = {
      id: QUOTE_ID,
      quote_number: "805-935",
      quote_letter: "A",
      status: "draft",
      customer_name: "Draft Customer",
    };
    state.lines = [{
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
    }];
    state.designs = [{
      id: "design-1",
      line_item_id: "line-1",
      variant: "A",
      product_type: "Roller Shades",
      supplier: "Norman",
      unit_price: 498,
      notes: "L1; staff routing note",
      customer_notes: "Use the existing valance",
      options_json: { line_ref: "L1", customer_note: "Match the kitchen trim", bracket: "Top Mount Bracket" },
      created_at: "2026-11-01T00:00:00Z",
    }];

    const response = await GET(call(QUOTE_ID, { token: SECRET }), { params: Promise.resolve({ id: QUOTE_ID }) });
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("application/pdf");
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(response.headers.get("x-robots-tag")).toBe("noindex");
    expect(response.headers.get("content-disposition")).toContain("805-quote-805-935-A.pdf");
    expect(Buffer.from(await response.arrayBuffer()).subarray(0, 5).toString()).toBe("%PDF-");
    expect(state.rendered?.status).toBe("draft");
    expect(state.rendered?.lines[0]?.options.join("\n")).toContain("Use the existing valance");
    expect(state.rendered?.lines[0]?.options.join("\n")).not.toContain("staff routing");
    expect(state.rendered?.lines[0]?.options.join("\n")).not.toContain("Top Mount Bracket");
    const writes = state.calls.filter((callName) => /insert|update|delete|upsert|rpc/.test(callName));
    expect(writes).toEqual([]);
    expect(state.calls.filter((callName) => callName.startsWith("select:"))).toEqual([
      "select:sales_quotes:*",
      "select:sales_quote_line_items:*",
      "select:sales_quote_designs:*",
    ]);
  });

  it("returns 503 when the database cannot be read", async () => {
    state.available = false;
    const offline = await GET(call(QUOTE_ID, { token: SECRET }), { params: Promise.resolve({ id: QUOTE_ID }) });
    expect(offline.status).toBe(503);
    state.available = true;
    state.quoteError = { message: "database unavailable" };
    const failed = await GET(call(QUOTE_ID, { token: SECRET }), { params: Promise.resolve({ id: QUOTE_ID }) });
    expect(failed.status).toBe(503);
    expect(await failed.text()).toBe("");
  });

  it("refuses the quote-builder bearer without reading the quote", async () => {
    vi.stubEnv("QUOTER_SERVICE_TOKEN", "quoter-token");
    const request = new NextRequest(`http://localhost/api/crm/sales-quotes/${QUOTE_ID}/pdf/`, {
      headers: { authorization: "Bearer quoter-token", "x-805-bot-token": SECRET },
    });
    const response = await GET(request, { params: Promise.resolve({ id: QUOTE_ID }) });
    expect(response.status).toBe(403);
    expect(state.calls).toEqual([]);
    expect(state.render).not.toHaveBeenCalled();
  });

  it("does not let the bot header get blocked before the route", () => {
    const response = proxy(new NextRequest(`https://www.805shutters.com/api/crm/sales-quotes/${QUOTE_ID}/pdf/`, {
      headers: { "x-805-bot-token": SECRET },
    }));
    expect(response.headers.get("x-middleware-next")).toBe("1");
    expect(response.status).not.toBe(401);
    expect(response.status).not.toBe(403);
  });
});
