import { PGlite } from "@electric-sql/pglite";
import { readFileSync } from "node:fs";
import { afterAll, expect, it } from "vitest";

const db = new PGlite();
afterAll(() => db.close());

it("builds new PO numbers and side marks without rewriting stored rows", async () => {
  await db.exec(`
    create role anon;
    create role authenticated;
    create role service_role;
    create table public.crm_quotes (id int primary key, side_mark text, quote_number text);
    create table public.sales_quotes (id int primary key, side_mark text);
    insert into public.crm_quotes values (1, 'Kingi 805-W1C', '805-W1C');
    insert into public.sales_quotes values (1, 'Kingi 805-W1C');
  `);
  await db.exec(readFileSync("supabase/migrations/20261129223000_po_and_side_mark_format.sql", "utf8"));

  const cases: Array<[string, string, string, string]> = [
    ["John Kingi", "805-W1C", "Kingi 805-W1C", "Kingi, John"],
    ["Maria de la Cruz", "805-A1B", "de la Cruz 805-A1B", "de la Cruz, Maria"],
    ["Mary Anne Smith-Jones", "805-ZZ9", "Smith-Jones 805-ZZ9", "Smith-Jones, Mary Anne"],
    ["Patrick O'Brien", "805-A1B", "O'Brien 805-A1B", "O'Brien, Patrick"],
    ["Kingi", "805-W1C", "Kingi 805-W1C", "Kingi"],
    ["ACME Shutters LLC", "805-A1B", "ACME Shutters LLC 805-A1B", "ACME Shutters LLC"],
    ["acme shutters llc", "805-A1B", "Acme Shutters LLC 805-A1B", "Acme Shutters LLC"],
    ["JOHN KINGI", "805-w1c", "Kingi 805-W1C", "Kingi, John"],
    ["maria de la cruz", "805-A1B", "de la Cruz 805-A1B", "de la Cruz, Maria"],
    ["", "805-A1B", "805-A1B", ""],
  ];
  for (const [name, job, po, side] of cases) {
    const row = await db.query<{ po: string | null; side: string | null }>(
      "select public.quote_po_number($1, $2) as po, public.quote_side_mark($1, $2) as side",
      [name, job],
    );
    expect(row.rows[0]?.po).toBe(po);
    expect(row.rows[0]?.side).toBe(side || null);
  }

  expect((await db.query("select side_mark, quote_number from public.crm_quotes")).rows).toEqual([
    { side_mark: "Kingi 805-W1C", quote_number: "805-W1C" },
  ]);
  expect((await db.query("select side_mark from public.sales_quotes")).rows).toEqual([
    { side_mark: "Kingi 805-W1C" },
  ]);
  const migration = readFileSync("supabase/migrations/20261129223000_po_and_side_mark_format.sql", "utf8");
  expect(migration).not.toMatch(/\bdrop\b/i);
  expect(migration).not.toMatch(/\bupdate\s+public\./i);
  expect(migration).not.toMatch(/\bdelete\s+from\b/i);
}, 30000);
