import { z } from "zod";
import { FETCH_READ_COLUMNS, type FetchReadTable } from "@/lib/crm/bot-single-writers";
import { issue, uuidSchema } from "./common";

const cellSchema = z.union([z.string(), z.number(), z.boolean(), z.null()]);

const FETCH_TABLES = Object.keys(FETCH_READ_COLUMNS) as FetchReadTable[];

export type FetchRequest = {
  table: FetchReadTable;
  id?: string;
  job_id?: string;
  quote_id?: string;
  line_item_id?: string;
  created_job_id?: string;
};

export type FetchResponse = {
  table: FetchReadTable;
  rows: Array<Record<string, string | number | boolean | null>>;
};

function asUnion<T>(members: z.ZodType<T>[]): [z.ZodType<T>, z.ZodType<T>, ...z.ZodType<T>[]] {
  return members as unknown as [z.ZodType<T>, z.ZodType<T>, ...z.ZodType<T>[]];
}

function requestFor(table: FetchReadTable): z.ZodType<FetchRequest> {
  const filters = FETCH_READ_COLUMNS[table].filters;
  const shape = {
    table: z.literal(table),
    ...Object.fromEntries(filters.map((filter) => [filter, uuidSchema.optional()])),
  };
  return z.object(shape).strict().superRefine((value, ctx) => {
    const record = value as Record<string, unknown>;
    const present = filters.filter((filter) => typeof record[filter] === "string");
    if (present.length !== 1) issue(ctx, "One id filter is required.");
  }) as z.ZodType<FetchRequest>;
}

function responseFor(table: FetchReadTable): z.ZodType<FetchResponse> {
  const shape = Object.fromEntries(
    FETCH_READ_COLUMNS[table].columns.split(",").map((column) => [column.trim(), cellSchema]),
  );
  return z.object({
    table: z.literal(table),
    rows: z.array(z.object(shape).strict()).max(20),
  }).strict() as z.ZodType<FetchResponse>;
}

/** GET /api/crm/fetch/ query, as an object: one allowlisted table and one UUID filter. */
export const fetchRequestSchema: z.ZodType<FetchRequest> = z.union(asUnion(FETCH_TABLES.map(requestFor)));

/** Body `handleBotFetch` returns: `{ table, rows }` and only the fixed columns. */
export const fetchResponseSchema: z.ZodType<FetchResponse> = z.union(asUnion(FETCH_TABLES.map(responseFor)));
