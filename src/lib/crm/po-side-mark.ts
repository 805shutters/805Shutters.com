/**
 * PO numbers and side marks for jobs created or ordered from 2026-11-29 on.
 *
 * Separator between the last name and the 805 job number is a single space.
 *   PO number:  `Kingi 805-W1C`
 *   Side mark:  `Kingi, First`
 *
 * Existing stored values are not rewritten. A stored side mark is sent as-is
 * unless it is the previous automatic shape (a name, a space, and an 805 job
 * number). A stored PO that is only the bare job number is the previous PO
 * shape and is rebuilt. Matching still accepts both shapes by the job-number
 * token (`805-W1C`, `Kingi 805-W1C`).
 *
 * Name rules:
 * - Whitespace is collapsed and control characters are removed.
 * - Letter case is preserved when the name already mixes case (`DiCiacchio`,
 *   `de la Cruz`, `O'Brien`). A name that is entirely upper or lower case is
 *   title-cased. Particles other than the first word stay lower case, and
 *   short company suffixes (`LLC`, `INC`, `CO`) stay upper case.
 * - A person's PO prefix is the surname, including particles and hyphens
 *   (`de la Cruz`, `Smith-Jones`). The side mark is `Last, First`, where
 *   First is every given name. Generational suffixes are not part of either.
 * - No given name: the side mark is the last name alone (`Kingi`). A single
 *   personal word is treated as that last name.
 * - No surname (blank name): the PO falls back to the bare job number and the
 *   side mark is empty.
 * - A business (a company word such as LLC, Inc, Group, or an `&`) uses the
 *   whole company name as the PO prefix and as the side mark.
 *
 * Vendor payloads in this repo (Norman, Onyx, Sundance, Lotus, Polar) do not
 * enforce a tighter length or a rejected character class. Control characters
 * are removed. Both fields are capped at 200 characters, the same cap as a
 * typed Quote V2 side mark. A PO keeps the job number and shortens the name.
 */

import { isLegacyQuoteId, isNewFormatQuoteId, normalizeQuoteId } from "@/lib/crm/quote-id";

/** Single space between the customer prefix and the 805 job number. */
export const PO_JOB_SEPARATOR = " ";

/** Shared cap. No vendor adapter in this repo imposes a lower one. */
export const PO_SIDE_MARK_MAX_LENGTH = 200;

export const VENDOR_FIELD_POLICY = {
  Norman: "No Norman payload length or character filter. Cap 200. Control characters removed. PO keeps the job number.",
  Onyx: "No Onyx payload length or character filter. Order-entry value_translation is empty, so the built value is stored as sent. Cap 200.",
  Sundance: "No Sundance payload length or character filter. Cap 200.",
  Lotus: "No Lotus payload length or character filter. Cap 200.",
  Polar: "No Polar payload length or character filter. Cap 200.",
} as const;

const GENERATIONAL_SUFFIXES = new Set([
  "jr", "sr", "ii", "iii", "iv", "v", "vi", "esq", "esquire", "junior", "senior", "2nd", "3rd", "4th",
]);

const NAME_PARTICLES = new Set([
  "de", "da", "del", "della", "di", "van", "von", "der", "den", "la", "le", "st", "ste", "ten", "ter",
  "du", "dos", "das", "bin", "ibn", "al", "el",
]);

const COMPANY_TOKENS = new Set([
  "llc", "inc", "incorporated", "corp", "corporation", "co", "company", "ltd", "limited", "llp", "pllc",
  "pc", "trust", "associates", "holdings", "group", "enterprises", "services", "solutions",
]);

const COMPANY_SUFFIXES_UPPER = new Set(["llc", "inc", "co", "ltd", "llp", "pc", "pllc"]);

export type ParsedCustomerName = {
  kind: "empty" | "person" | "business";
  /** Surname for a person, or the full company name. Empty when kind is empty. */
  label: string;
  lastName: string | null;
  /** Given names joined by spaces. Null when there is no separate given name. */
  firstName: string | null;
};

function stripControls(value: string): string {
  return value.replace(/[\u0000-\u001F\u007F]/g, " ");
}

function collapseSpaces(value: string): string {
  return stripControls(value).trim().replace(/\s+/g, " ");
}

function bareToken(token: string): string {
  return token.toLowerCase().replace(/[^a-z0-9]/g, "");
}

function isUniformCase(value: string): boolean {
  const letters = value.replace(/[^A-Za-z]/g, "");
  if (!letters) return false;
  return letters === letters.toUpperCase() || letters === letters.toLowerCase();
}

function recaseToken(token: string, uniform: boolean, lowercaseParticle: boolean): string {
  if (!uniform) return token;
  return token.split(/([^A-Za-z0-9]+)/).map((piece) => {
    if (!/[A-Za-z0-9]/.test(piece)) return piece;
    const bare = piece.toLowerCase().replace(/[^a-z0-9]/g, "");
    if (COMPANY_SUFFIXES_UPPER.has(bare)) return piece.toUpperCase();
    if (lowercaseParticle && NAME_PARTICLES.has(bare)) return piece.toLowerCase();
    if (/^\d+$/.test(piece)) return piece;
    const first = piece.charAt(0).toUpperCase();
    return first + piece.slice(1).toLowerCase();
  }).join("");
}

function isGenerationalSuffix(token: string): boolean {
  return GENERATIONAL_SUFFIXES.has(bareToken(token));
}

function isCompanyToken(token: string): boolean {
  return COMPANY_TOKENS.has(bareToken(token)) || token.includes("&");
}

function looksLikeCompany(tokens: string[]): boolean {
  return tokens.some((token) => isCompanyToken(token));
}

function stripGenerationalSuffixes(tokens: string[], keepOne: boolean): string[] {
  const remaining = [...tokens];
  while (remaining.length > (keepOne ? 1 : 0) && isGenerationalSuffix(remaining[remaining.length - 1] ?? "")) {
    remaining.pop();
  }
  return remaining;
}

function clip(value: string): string {
  const cleaned = collapseSpaces(value);
  return cleaned.length <= PO_SIDE_MARK_MAX_LENGTH ? cleaned : cleaned.slice(0, PO_SIDE_MARK_MAX_LENGTH).trimEnd();
}

function fitPo(prefix: string, job: string): string {
  const full = `${prefix}${PO_JOB_SEPARATOR}${job}`;
  if (full.length <= PO_SIDE_MARK_MAX_LENGTH) return full;
  const room = PO_SIDE_MARK_MAX_LENGTH - PO_JOB_SEPARATOR.length - job.length;
  if (room < 1) return job.slice(0, PO_SIDE_MARK_MAX_LENGTH);
  return `${prefix.slice(0, room).trimEnd()}${PO_JOB_SEPARATOR}${job}`;
}

function normalizedTokens(value: string): string[] {
  const cleaned = collapseSpaces(value);
  if (!cleaned) return [];
  const uniform = isUniformCase(cleaned);
  return cleaned.split(" ").filter(Boolean).map((token, index) => recaseToken(token, uniform, index > 0));
}

function surnameTokens(tokens: string[]): string[] {
  const surname = [tokens[tokens.length - 1] ?? ""];
  for (let index = tokens.length - 2; index >= 1; index -= 1) {
    if (!NAME_PARTICLES.has(bareToken(tokens[index] ?? ""))) break;
    surname.unshift(tokens[index] ?? "");
  }
  return surname.filter(Boolean);
}

function personFromTokens(tokens: string[]): { lastName: string; firstName: string | null } | null {
  const name = stripGenerationalSuffixes(tokens, true);
  if (!name.length || looksLikeCompany(name)) return null;
  if (name.length === 1) {
    const only = name[0] ?? "";
    if (!/[a-z]/i.test(only) || /^[a-z]\.?$/i.test(only)) return null;
    return { lastName: only, firstName: null };
  }
  const surname = surnameTokens(name);
  const given = name.slice(0, name.length - surname.length);
  const lastName = surname.join(" ");
  if (!/[a-z]/i.test(lastName) || /^[a-z]\.?$/i.test(lastName)) return null;
  const firstName = given.join(" ").trim();
  return { lastName, firstName: firstName || null };
}

export function parseCustomerName(customerName: string): ParsedCustomerName {
  const tokens = normalizedTokens(customerName);
  if (!tokens.length) return { kind: "empty", label: "", lastName: null, firstName: null };
  if (looksLikeCompany(tokens)) {
    const label = tokens.join(" ");
    return { kind: "business", label, lastName: null, firstName: null };
  }

  const commaAt = tokens.findIndex((token) => token.includes(","));
  if (commaAt >= 0) {
    const commaToken = tokens[commaAt] ?? "";
    const [head, ...tail] = commaToken.split(",");
    const left = stripGenerationalSuffixes(
      [...tokens.slice(0, commaAt), head].map((token) => token.trim()).filter(Boolean),
      true,
    );
    const right = stripGenerationalSuffixes(
      [...tail, ...tokens.slice(commaAt + 1)].map((token) => token.trim()).filter(Boolean),
      false,
    );
    if (looksLikeCompany([...left, ...right])) {
      const label = tokens.join(" ").replace(/\s*,\s*/g, ", ");
      return { kind: "business", label: collapseSpaces(label), lastName: null, firstName: null };
    }
    if (right.length === 0) {
      const person = personFromTokens(left);
      if (!person) return { kind: "empty", label: "", lastName: null, firstName: null };
      return { kind: "person", label: person.lastName, lastName: person.lastName, firstName: person.firstName };
    }
    const lastName = left.join(" ");
    const firstName = right.join(" ");
    if (!/[a-z]/i.test(lastName) || /^[a-z]\.?$/i.test(lastName)) {
      return { kind: "empty", label: "", lastName: null, firstName: null };
    }
    return { kind: "person", label: lastName, lastName, firstName: firstName || null };
  }

  const person = personFromTokens(tokens);
  if (!person) return { kind: "empty", label: "", lastName: null, firstName: null };
  return { kind: "person", label: person.lastName, lastName: person.lastName, firstName: person.firstName };
}

/**
 * Last name only. Null for a blank name, a single word, or a business.
 * Kept for callers that still need the strict surname, not the PO prefix.
 */
export function deriveCustomerLastName(customerName: string): string | null {
  const parsed = parseCustomerName(customerName);
  if (parsed.kind !== "person" || !parsed.firstName || !parsed.lastName) return null;
  return parsed.lastName;
}

/** `Last, First`, or just `Last` when there is no given name. Company name for a business. */
export function buildSideMark(customerName: string): string | null {
  const parsed = parseCustomerName(customerName);
  if (parsed.kind === "empty") return null;
  if (parsed.kind === "business") return clip(parsed.label);
  if (!parsed.lastName) return null;
  if (!parsed.firstName) return clip(parsed.lastName);
  return clip(`${parsed.lastName}, ${parsed.firstName}`);
}

/**
 * Last name, one space, then the 805 job number. A business uses its company
 * name. A blank name falls back to the job number alone.
 */
export function buildPoNumber(customerName: string, jobNumber: string): string | null {
  const job = normalizeQuoteId(jobNumber);
  if (!job) return null;
  const parsed = parseCustomerName(customerName);
  const prefix = parsed.kind === "business" ? parsed.label : parsed.lastName || "";
  if (!prefix) return clip(job);
  return fitPo(prefix, job);
}

/**
 * Side mark for a manufacturer order that has not been placed yet.
 * A typed value is kept. A stored value without an 805 job-number token is
 * kept (a room mark, or a side mark already in Last, First form). A stored
 * value that is the old automatic `Name 805-XXXX` form is rebuilt.
 */
export function sideMarkForNewOrder(input: {
  customerName: string;
  storedSideMark?: string | null;
  overridden?: boolean;
}): string | null {
  const stored = collapseSpaces(input.storedSideMark || "");
  const built = buildSideMark(input.customerName);
  if (input.overridden && stored) return clip(stored);
  if (!stored) return built;
  const tokens = extractJobNumbers(stored);
  if (tokens.length === 1 && !stored.includes(",") && built) return built;
  return clip(stored);
}

/**
 * PO for a manufacturer order that has not been placed yet.
 * A stored PO that is only the bare job number is the old format and is rebuilt.
 * Any other stored PO is left unchanged.
 */
export function poNumberForOutbound(input: {
  customerName?: string | null;
  jobNumber?: string | null;
  storedPoNumber?: string | null;
}): string | null {
  const stored = collapseSpaces(input.storedPoNumber || "");
  const jobFromStored = extractJobNumbers(stored);
  const job = normalizeQuoteId(input.jobNumber || "") || jobFromStored[0] || "";
  const storedIsBareJob = Boolean(stored) && jobFromStored.length === 1 && stripJobNumberToken(stored) === ""
    && (!job || jobFromStored[0] === job || normalizeQuoteId(stored) === job);
  if (stored && !storedIsBareJob) return clip(stored);
  return buildPoNumber(input.customerName || "", job);
}

const JOB_TOKEN = /(?:^|[^A-Z0-9])805-/g;

/** Every 805 job number in the text, longest valid token at each hit, uppercased. */
export function extractJobNumbers(value: string): string[] {
  const found: string[] = [];
  const upper = value.toUpperCase();
  JOB_TOKEN.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = JOB_TOKEN.exec(upper))) {
    const start = match.index + match[0].length - "805-".length;
    const token = (upper.slice(start).match(/^805-[A-Z0-9-]+/)?.[0] ?? "").replace(/-+$/g, "");
    let chosen: string | null = null;
    for (let length = token.length; length >= "805-X".length; length -= 1) {
      const candidate = token.slice(0, length);
      const next = upper[start + candidate.length] ?? "";
      if (next && /[A-Z0-9]/.test(next)) continue;
      if (isNewFormatQuoteId(candidate) || isLegacyQuoteId(candidate)) {
        chosen = normalizeQuoteId(candidate);
        break;
      }
    }
    if (chosen && !found.includes(chosen)) found.push(chosen);
    JOB_TOKEN.lastIndex = start + "805-".length;
  }
  return found;
}

/** Remove 805 job-number tokens, leaving the surrounding name text. */
export function stripJobNumberToken(value: string): string {
  const tokens = extractJobNumbers(value);
  if (!tokens.length) return collapseSpaces(value);
  let result = value;
  for (const token of tokens) {
    result = result.replace(new RegExp(token.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "ig"), " ");
  }
  return collapseSpaces(result).replace(/^[\s,.-]+|[\s,.-]+$/g, "").trim();
}

/**
 * True when `value` is the job number or contains it as a token.
 * `805-W1C` and `Kingi 805-W1C` both match `805-W1C`. `805-257` does not match `805-0257`.
 */
export function poOrSideMarkMatchesJob(value: string | null | undefined, jobNumber: string): boolean {
  const job = normalizeQuoteId(jobNumber);
  if (!job || !value?.trim()) return false;
  if (normalizeQuoteId(value) === job) return true;
  return extractJobNumbers(value).includes(job);
}
