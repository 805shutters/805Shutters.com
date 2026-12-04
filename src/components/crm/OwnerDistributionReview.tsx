"use client";
import { useEffect, useState } from "react";
import type { Session } from "@supabase/supabase-js";
import type { ownerDistributionReadiness } from "@/lib/crm/owner-distribution";
type Result = {
  asOf: string; rows: ReturnType<typeof ownerDistributionReadiness>[];
  bankEvidence: { id: string; amount: number; status: string; counterparty_name: string; note: string; posted_at: string }[];
  wakeEvidence: { id: string; wake_status: string | null }[];
};
const money = (n: number | null) => n === null ? "Unverified" : new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(n);
const localDate = (s: string) => new Intl.DateTimeFormat("en-CA", { timeZone: "America/Los_Angeles", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(s));
export function OwnerDistributionReview({ session }: { session: Session }) {
  const [data, setData] = useState<Result | null>(null), [error, setError] = useState("");
  const [since, setSince] = useState(() => `${localDate(new Date().toISOString()).slice(0, 7)}-01`);
  const [through, setThrough] = useState(() => localDate(new Date().toISOString()));
  const [loading, setLoading] = useState(false);
  async function load() {
    setLoading(true); setError("");
    try {
      const r = await fetch("/api/crm/owner-distributions/", { headers: { Authorization: `Bearer ${session.access_token}` } });
      const result = await r.json();
      if (!r.ok) throw new Error(result.message || "Distribution evidence is unavailable.");
      setData(result);
    } catch (e) { setData(null); setError(e instanceof Error ? e.message : "Unable to load readiness."); }
    finally { setLoading(false); }
  }
  // This panel makes no mutation requests and has no transfer control.
  useEffect(() => { void load(); }, [session.access_token]); // eslint-disable-line react-hooks/exhaustive-deps
  const rows = (data?.rows || []).filter(r => { const date = r.completedAt ? localDate(r.completedAt) : r.scheduledDate; return Boolean(date && date >= since && date <= through); });
  return <section className="my-6 rounded border p-4" aria-label="Owner distribution readiness">
    <h2 className="text-2xl font-semibold">Owner distribution readiness</h2>
    <p>Verified job profit and the money in your bank account are separate. This review initiates no transfers.</p>
    <div className="my-3 flex flex-wrap gap-4"><label>Installed or scheduled since <input aria-label="Distribution review start date" type="date" value={since} onChange={e => setSince(e.target.value)} /></label>
      <label>Through <input aria-label="Distribution review end date" type="date" value={through} onChange={e => setThrough(e.target.value)} /></label>
      <button type="button" onClick={() => void load()} disabled={loading}>{loading ? "Checking…" : "Refresh readiness"}</button></div>
    {error && <p role="alert">{error}</p>}
    {data && <><p><strong>{money(rows.reduce((sum, r) => sum + r.eligibleAmount, 0))} verified eligible</strong> · {rows.length} job scopes · checked {new Date(data.asOf).toLocaleString("en-US", { timeZone: "America/Los_Angeles" })} PT</p>
      <p>Scheduled visits remain unverified until completion evidence arrives. Return visits can affect an older sale; each contract is shown separately.</p>
      <p>This list covers linked CRM records. Check MTS completion reports for missing jobs and unlinked return visits before treating the list as complete.</p>
      {rows.map(r => <details key={r.key} className="my-3 rounded border p-3"><summary><strong>{r.customerName} · {r.quoteNumber || "Legacy job"}</strong> · {r.completedAt ? `Completed ${localDate(r.completedAt)}` : `Scheduled ${r.scheduledDate}; completion unverified`} · {money(r.eligibleAmount)} eligible</summary>
        <div className="overflow-x-auto"><table><tbody>
          <tr><th>Customer total / recorded received</th><td>{money(r.customerTotal)} / {money(r.received)}</td></tr>
          <tr><th>Manufacturer cost / expenses including remakes</th><td>{money(r.cogs)} / {money(r.expenses)}</td></tr>
          <tr><th>Jessica commission</th><td>{money(r.commission)}</td></tr>
          <tr><th>MTS invoice / cost</th><td>{r.installationInvoiceNumber || "Missing"} / {money(r.installationCost)}</td></tr>
          <tr><th>Processing fees</th><td>{money(r.processingFees)}</td></tr>
          <tr><th>Reserves: payoff / marketing / tax</th><td>{r.reserves ? `${money(r.reserves.payoff)} / ${money(r.reserves.marketing)} / ${money(r.reserves.tax)}` : "Policy needs confirmation"}</td></tr>
          <tr><th>Provisional profit before prior distributions</th><td>{money(r.provisionalProfit)}</td></tr>
        </tbody></table></div>
        <ul className="ml-5 list-disc">{r.blockers.map(b => <li key={b}>{b}</li>)}</ul>
        <small>{r.transferStatus}. Source: {r.key}</small>
      </details>)}
      {!rows.length && <p>No linked jobs fall in this window. Check MTS completion reports before treating the population as complete.</p>}
      <details className="mt-4"><summary>Bank and workflow evidence</summary><p>Last {data.wakeEvidence.length} webhook events: {data.wakeEvidence.filter(w => w.wake_status === "accepted").length} accepted by the downstream HTTP endpoint; {data.wakeEvidence.filter(w => ["pending", "failed", "unconfigured"].includes(w.wake_status || "")).length} need delivery review; {data.wakeEvidence.filter(w => !w.wake_status).length} have no historical delivery proof. HTTP acceptance does not prove the bot recorded a distribution.</p>
      {data.bankEvidence.filter(b => b.amount < 0 && /MTS/i.test(b.counterparty_name || "") && b.posted_at && localDate(b.posted_at) >= since).map(b => <p key={b.id}>{money(-b.amount)} · {b.status} · {b.note || b.counterparty_name}<br/><small>{b.id} · Sent ACH requires recipient settlement proof.</small></p>)}</details>
    </>}
  </section>;
}
