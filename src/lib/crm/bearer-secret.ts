import { createHash, timingSafeEqual } from "node:crypto";

/**
 * True when the Authorization header is exactly `Bearer <secret>`.
 * Both sides are hashed and compared in constant time, so the response time
 * does not reveal how much of a guessed secret was correct. A missing or
 * blank secret never matches.
 */
export function bearerSecretMatches(
  header: string | null | undefined,
  secret: string | null | undefined,
): boolean {
  if (!secret) return false;
  const provided = createHash("sha256").update(header ?? "", "utf8").digest();
  const expected = createHash("sha256").update(`Bearer ${secret}`, "utf8").digest();
  return timingSafeEqual(provided, expected);
}
