export const QUANTITY_SOURCES = ["heard", "typed", "defaulted"] as const;

export type QuantitySource = (typeof QUANTITY_SOURCES)[number];

const QUANTITY_SOURCE_ERROR = "quantitySource must be heard, typed, or defaulted";

export function isQuantitySource(value: unknown): value is QuantitySource {
  return typeof value === "string" && (QUANTITY_SOURCES as readonly string[]).includes(value);
}

export function parseOptionalQuantitySource(
  value: unknown,
): { ok: true; source: QuantitySource | undefined } | { ok: false; error: string } {
  if (value === undefined || value === null || value === "") {
    return { ok: true, source: undefined };
  }
  if (isQuantitySource(value)) {
    return { ok: true, source: value };
  }
  return { ok: false, error: QUANTITY_SOURCE_ERROR };
}

export function quantitySourceFromRow(
  stored: string | null | undefined,
): QuantitySource | null {
  return isQuantitySource(stored) ? stored : null;
}

export function quantitySourceFromVoice(input: {
  quantitySpoken?: boolean | null;
  supplied: boolean;
}): QuantitySource {
  if (!input.supplied || input.quantitySpoken === false) {
    return "defaulted";
  }
  return "heard";
}
