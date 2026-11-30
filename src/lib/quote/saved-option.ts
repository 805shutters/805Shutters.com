/** Saved manufacturer specs that a draft moved under options_json.internal_spec_v1. */
export const INTERNAL_SPEC_V1_KEY = "internal_spec_v1";

function record(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {};
}

/**
 * Order and vendor readers: a top-level option wins when the key is present.
 * Otherwise the same key is read from options_json.internal_spec_v1.
 */
export function readSavedOption(source: unknown, key: string): unknown {
  const top = record(source);
  if (Object.prototype.hasOwnProperty.call(top, key)) return top[key];
  const nested = record(top[INTERNAL_SPEC_V1_KEY]);
  if (Object.prototype.hasOwnProperty.call(nested, key)) return nested[key];
  return undefined;
}

/**
 * Flat option map for order packets. Nested internal_spec_v1 scalars are
 * promoted, and any top-level key replaces the nested value. The nested
 * object itself is not copied.
 */
export function savedOptionRecord(source: unknown): Record<string, unknown> {
  const top = record(source);
  const nested = record(top[INTERNAL_SPEC_V1_KEY]);
  const merged: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(nested)) {
    if (key === INTERNAL_SPEC_V1_KEY) continue;
    merged[key] = value;
  }
  for (const [key, value] of Object.entries(top)) {
    if (key === INTERNAL_SPEC_V1_KEY) continue;
    merged[key] = value;
  }
  return merged;
}
