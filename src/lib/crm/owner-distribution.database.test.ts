import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { expect, it } from "vitest";
it("keeps bank evidence private and separate from payment and transfer ledgers", async () => {
  const db = new PGlite();
  try {
    await db.exec("create role anon; create role authenticated; create role service_role; create table crm_mercury_events(id text primary key);");
    await db.exec(readFileSync("supabase/migrations/20261204163342_owner_distribution_bank_evidence.sql", "utf8"));
    await db.exec("insert into crm_mercury_transactions(id,amount,status) values('ach',-140,'sent');");
    const r = await db.query<{ amount: string; status: string }>("select amount,status from crm_mercury_transactions");
    expect(r.rows[0]).toEqual({ amount: "-140.00", status: "sent" });
    await db.exec("set role authenticated");
    await expect(db.query("select * from crm_mercury_transactions")).rejects.toThrow(/permission denied/);
    await db.exec("reset role; set role service_role");
    expect((await db.query("select id from crm_mercury_transactions")).rows).toHaveLength(1);
  } finally { await db.close(); }
});
