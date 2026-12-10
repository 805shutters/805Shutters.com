import { describe, expect, it } from "vitest";
import { bearerSecretMatches } from "./bearer-secret";

describe("bearerSecretMatches", () => {
  it("accepts only the exact bearer header", () => {
    expect(bearerSecretMatches("Bearer s3cret", "s3cret")).toBe(true);
    expect(bearerSecretMatches("Bearer s3cret ", "s3cret")).toBe(false);
    expect(bearerSecretMatches("bearer s3cret", "s3cret")).toBe(false);
    expect(bearerSecretMatches("Bearer s3cre", "s3cret")).toBe(false);
    expect(bearerSecretMatches("s3cret", "s3cret")).toBe(false);
  });

  it("fails closed without a header or a configured secret", () => {
    expect(bearerSecretMatches(null, "s3cret")).toBe(false);
    expect(bearerSecretMatches(undefined, "s3cret")).toBe(false);
    expect(bearerSecretMatches("Bearer undefined", undefined)).toBe(false);
    expect(bearerSecretMatches("Bearer ", "")).toBe(false);
  });
});
