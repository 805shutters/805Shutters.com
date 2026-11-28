import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it } from "vitest";
import { NextRequest } from "next/server";
import { proxy } from "@/proxy";
import { QUOTER_FRONT_DOOR_ROUTES } from "@/lib/crm/quoter-service-auth";
import {
  BOT_SCOPE_DENIED_MESSAGE,
  CRM_WRITER_JOB_ROUTES,
  FETCH_BOT_TOKEN_ENV,
  FETCH_READ_COLUMNS,
  FETCH_READ_ROUTES,
  JOB_TABLES,
  QUOTE_BUILDER_TOKEN_ENV,
  QUOTE_TABLES,
  botAllowsRoute,
  botSingleWriterGuard,
  handleBotFetch,
  identifyBotToken,
  type BotFetchDb,
} from "@/lib/crm/bot-single-writers";

const WRITER = "writer-token-not-a-live-secret";
const BUILDER = "builder-token-not-a-live-secret";
const FETCH = "fetch-token-not-a-live-secret";
const JOB_ID = "11111111-1111-4111-8111-111111111111";

const ORIGINAL = {
  writer: process.env.EMAIL_INTAKE_BOT_TOKEN,
  builder: process.env.QUOTER_SERVICE_TOKEN,
  fetch: process.env.FETCH_BOT_TOKEN,
};

function restoreEnv() {
  restore("EMAIL_INTAKE_BOT_TOKEN", ORIGINAL.writer);
  restore("QUOTER_SERVICE_TOKEN", ORIGINAL.builder);
  restore("FETCH_BOT_TOKEN", ORIGINAL.fetch);
}

function restore(name: string, value: string | undefined) {
  if (value === undefined) delete process.env[name];
  else process.env[name] = value;
}

function request(path: string, method = "GET", token?: string) {
  return new NextRequest(`https://www.805shutters.com${path}`, {
    method,
    headers: token ? { authorization: `Bearer ${token}` } : {},
  });
}

afterEach(restoreEnv);

describe("bot token scope", () => {
  it("fails closed when a token is unset, blank, or shared", () => {
    delete process.env.EMAIL_INTAKE_BOT_TOKEN;
    delete process.env.QUOTER_SERVICE_TOKEN;
    delete process.env.FETCH_BOT_TOKEN;
    expect(identifyBotToken(WRITER)).toBeNull();
    process.env.EMAIL_INTAKE_BOT_TOKEN = "  ";
    expect(identifyBotToken(WRITER)).toBeNull();
    process.env.EMAIL_INTAKE_BOT_TOKEN = WRITER;
    process.env.QUOTER_SERVICE_TOKEN = WRITER;
    expect(identifyBotToken(WRITER)).toBe("ambiguous");
    expect(botSingleWriterGuard(request("/api/crm/email-intake", "POST", WRITER))?.status).toBe(403);
  });

  it("lets each bot token call only its own routes", () => {
    process.env.EMAIL_INTAKE_BOT_TOKEN = WRITER;
    process.env.QUOTER_SERVICE_TOKEN = BUILDER;
    process.env.FETCH_BOT_TOKEN = FETCH;

    expect(botAllowsRoute("crm_writer", "POST", "/api/crm/email-intake/")).toBe(true);
    expect(botAllowsRoute("crm_writer", "GET", "/api/crm/email-intake")).toBe(false);
    expect(botAllowsRoute("crm_writer", "POST", "/api/crm/jobs")).toBe(false);
    expect(botAllowsRoute("crm_writer", "POST", QUOTER_FRONT_DOOR_ROUTES[0])).toBe(false);
    expect(botAllowsRoute("quote_builder", "POST", "/api/crm/quote-front-door/draft")).toBe(true);
    expect(botAllowsRoute("quote_builder", "POST", "/api/crm/email-intake")).toBe(false);
    expect(botAllowsRoute("quote_builder", "POST", "/api/crm/quotes/example/send")).toBe(false);
    expect(botAllowsRoute("fetch", "GET", "/api/crm/fetch")).toBe(true);
    expect(botAllowsRoute("fetch", "POST", "/api/crm/fetch")).toBe(false);
    expect(botAllowsRoute("fetch", "GET", "/api/crm/jobs")).toBe(false);

    expect(botSingleWriterGuard(request("/api/crm/email-intake", "POST", WRITER))).toBeNull();
    expect(botSingleWriterGuard(request("/api/crm/quote-front-door/draft", "POST", WRITER))?.status).toBe(403);
    expect(botSingleWriterGuard(request("/api/crm/fetch", "GET", BUILDER))?.status).toBe(403);
    expect(botSingleWriterGuard(request("/api/crm/email-intake", "POST", FETCH))?.status).toBe(403);
    expect(botSingleWriterGuard(request("/api/crm/jobs", "POST", "staff-session"))).toBeNull();
    expect(botSingleWriterGuard(request("/api/cron/order-cogs", "POST", WRITER))?.status).toBe(403);

    const allowed = proxy(request("/api/crm/email-intake/", "POST", WRITER));
    expect(allowed.headers.get("x-middleware-next")).toBe("1");
    const blocked = proxy(request("/api/crm/quotes/example/send", "POST", WRITER));
    expect(blocked.status).toBe(403);
    expect(proxy(request("/api/crm/jobs", "POST")).headers.get("x-middleware-next")).toBe("1");
  });

  it("keeps the quote builder on the existing front door and names the migration tables", () => {
    const sql = readFileSync("supabase/migrations/20261129140000_bot_single_writer_roles.sql", "utf8");
    const executable = sql.replace(/--.*$/gm, "");
    expect(executable).toContain("nologin");
    expect(executable).not.toMatch(/\brevoke\b/i);
    expect(executable).not.toMatch(/\bdrop\b/i);
    expect(executable).not.toMatch(/\bdelete\s+from\b/i);
    expect(executable).not.toMatch(/\balter\s+table\b/i);
    expect(executable).not.toMatch(/\bpassword\s+'/i);
    expect(executable).not.toMatch(/\bwith\s+login\b/i);
    expect(executable).not.toMatch(/service_role/);
    for (const table of [...JOB_TABLES, ...QUOTE_TABLES]) expect(sql).toContain(`'${table}'`);
    expect(CRM_WRITER_JOB_ROUTES).toEqual(["/api/crm/email-intake"]);
    expect(FETCH_READ_ROUTES).toEqual(["/api/crm/fetch"]);
    expect(QUOTE_BUILDER_TOKEN_ENV).toBe("QUOTER_SERVICE_TOKEN");
    expect(FETCH_BOT_TOKEN_ENV).toBe("FETCH_BOT_TOKEN");
    for (const route of QUOTER_FRONT_DOOR_ROUTES) expect(botAllowsRoute("quote_builder", "POST", route)).toBe(true);
    const columns = Object.values(FETCH_READ_COLUMNS).map((spec) => spec.columns).join(",");
    expect(columns).not.toMatch(/share_token|signature|password|service_role/i);
  });
});

describe("fetch read route", () => {
  function db(rows: unknown[]): BotFetchDb {
    const query = {
      eq() {
        return query;
      },
      limit() {
        return Promise.resolve({ data: rows, error: null });
      },
    };
    return { from: () => ({ select: () => query }) };
  }

  it("returns one allowlisted row and refuses other bots and filters", async () => {
    process.env.FETCH_BOT_TOKEN = FETCH;
    process.env.EMAIL_INTAKE_BOT_TOKEN = WRITER;
    const ok = await handleBotFetch(request(`/api/crm/fetch?table=crm_jobs&id=${JOB_ID}`, "GET", FETCH), db([{ id: JOB_ID, status: "sold" }]));
    expect(ok.status).toBe(200);
    expect(await ok.json()).toEqual({ table: "crm_jobs", rows: [{ id: JOB_ID, status: "sold" }] });
    expect(ok.headers.get("cache-control")).toBe("private, no-store");

    expect((await handleBotFetch(request(`/api/crm/fetch?table=crm_jobs&id=${JOB_ID}`, "GET", WRITER), db([]))).status).toBe(403);
    expect((await handleBotFetch(request("/api/crm/fetch?table=crm_jobs", "GET", FETCH), db([]))).status).toBe(400);
    expect((await handleBotFetch(request(`/api/crm/fetch?table=crm_profiles&id=${JOB_ID}`, "GET", FETCH), db([]))).status).toBe(400);
    expect((await handleBotFetch(request(`/api/crm/fetch?table=sales_quotes&id=${JOB_ID}&share_token=1`, "GET", FETCH), db([]))).status).toBe(400);
    expect((await handleBotFetch(request(`/api/crm/fetch?table=crm_jobs&id=${JOB_ID}`, "POST", FETCH), db([]))).status).toBe(403);

    delete process.env.FETCH_BOT_TOKEN;
    expect((await handleBotFetch(request(`/api/crm/fetch?table=crm_jobs&id=${JOB_ID}`, "GET", FETCH), db([]))).status).toBe(503);
    expect((await handleBotFetch(request("/api/crm/fetch?table=crm_jobs", "GET"), db([]))).status).toBe(503);
  });

  it("does not call the database when the token is refused", async () => {
    process.env.FETCH_BOT_TOKEN = FETCH;
    process.env.EMAIL_INTAKE_BOT_TOKEN = WRITER;
    let called = false;
    const spy: BotFetchDb = {
      from() {
        called = true;
        throw new Error("should not read");
      },
    };
    const denied = await handleBotFetch(request(`/api/crm/fetch?table=crm_jobs&id=${JOB_ID}`, "GET", "nope"), spy);
    expect(denied.status).toBe(401);
    expect(await denied.json()).toEqual({ message: "Unauthorized" });
    expect(called).toBe(false);
    const writer = await handleBotFetch(request(`/api/crm/fetch?table=sales_quotes&id=${JOB_ID}`, "GET", WRITER), spy);
    expect(writer.status).toBe(403);
    expect(await writer.json()).toEqual({ message: BOT_SCOPE_DENIED_MESSAGE });
    expect(called).toBe(false);
  });
});
