import { parseCatalogUnit, type CatalogUnit } from "../catalog/units.js";
import { normalizeRateCardName } from "./normalize.js";

/**
 * Spoken units that mean a catalog unit. Storage and catalog POST stay
 * strict (`parseCatalogUnit`); only the voice match path folds these.
 */
const VOICE_UNIT_ALIASES: Readonly<Record<string, CatalogUnit>> = {
  foot: "foot",
  feet: "foot",
  ft: "foot",
  "'": "foot",
  "’": "foot",
  "′": "foot",
  meter: "meter",
  meters: "meter",
  metre: "meter",
  metres: "meter",
  m: "meter",
  hour: "hour",
  hours: "hour",
  hr: "hour",
  hrs: "hour",
  h: "hour",
  job: "job",
  jobs: "job",
};

/**
 * Catalog unit for a spoken unit. Case, trailing . ' ′, and the aliases
 * above fold onto each/hour/meter/sqm/foot/sqft/job. Unknown text stays null.
 */
export function canonicalVoiceUnit(value: unknown): CatalogUnit | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (trimmed === "") return null;
  const direct = parseCatalogUnit(trimmed) ?? parseCatalogUnit(trimmed.toLowerCase());
  if (direct) return direct;
  return aliasVoiceUnit(trimmed.toLowerCase());
}

function aliasVoiceUnit(lower: string): CatalogUnit | null {
  const exact = VOICE_UNIT_ALIASES[lower];
  if (exact) return exact;
  const stripped = lower.replace(/['’′.]+$/g, "");
  if (stripped === lower || stripped === "") return null;
  return parseCatalogUnit(stripped) ?? VOICE_UNIT_ALIASES[stripped] ?? null;
}

/**
 * Exact stored key first, then the other singular/plural of the last word.
 * "sockets" also tries "socket"; "socket" also tries "sockets".
 * The rate-card row itself is not rewritten.
 */
export function rateCardNameLookupKeys(name: string): string[] {
  const normalized = normalizeRateCardName(name);
  if (normalized === "") return [];
  const parts = normalized.split(" ");
  const last = parts[parts.length - 1] ?? "";
  const flipped = otherNumber(last);
  if (!flipped || flipped === last) return [normalized];
  const variant = [...parts.slice(0, -1), flipped].join(" ");
  if (variant === normalized) return [normalized];
  return [normalized, variant];
}

function otherNumber(token: string): string | null {
  const singular = singularizeToken(token);
  if (singular !== token) return singular;
  const plural = pluralizeToken(token);
  if (plural !== token) return plural;
  return null;
}

function singularizeToken(token: string): string {
  if (token === "feet") return "foot";
  if (token.length <= 3) return token;
  if (token.endsWith("ies") && token.length > 4) {
    return `${token.slice(0, -3)}y`;
  }
  if (/(?:xes|ches|shes|sses|zes)$/.test(token)) {
    return token.slice(0, -2);
  }
  if (token.endsWith("s") && !token.endsWith("ss")) {
    return token.slice(0, -1);
  }
  return token;
}

function pluralizeToken(token: string): string {
  if (token === "foot") return "feet";
  if (token.endsWith("ss")) return `${token}es`;
  if (token.endsWith("s")) return token;
  if (token.length >= 2 && /[^aeiou]y$/.test(token)) {
    return `${token.slice(0, -1)}ies`;
  }
  if (/(?:x|ch|sh|z)$/.test(token)) return `${token}es`;
  return `${token}s`;
}
