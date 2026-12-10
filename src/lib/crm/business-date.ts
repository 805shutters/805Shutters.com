const pacificFormatter = new Intl.DateTimeFormat("en-CA", {
  timeZone: "America/Los_Angeles",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});
export function businessDate(value: string | null | undefined): string | null {
  if (!value || !Number.isFinite(Date.parse(value))) return null;
  if (/^\d{4}-\d{2}-\d{2}$/.test(value))
    return new Date(value).toISOString().slice(0, 10) === value ? value : null;
  return pacificFormatter.format(new Date(value));
}

/** The calendar date in Pacific time for an instant. Never use the UTC date:
 * after 4 PM Pacific it is already tomorrow in UTC. */
export function businessDateOf(instant: Date): string {
  return pacificFormatter.format(instant);
}

/** Today's calendar date in Pacific time, as YYYY-MM-DD. */
export function businessToday(now: Date = new Date()): string {
  return pacificFormatter.format(now);
}
