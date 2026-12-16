export const QUANTITY_SOURCES = ['heard', 'typed', 'defaulted'] as const;

export type QuantitySource = (typeof QUANTITY_SOURCES)[number];

export function parseQuantitySource(value: unknown): QuantitySource | undefined {
  if (typeof value !== 'string') return undefined;
  return (QUANTITY_SOURCES as readonly string[]).includes(value)
    ? (value as QuantitySource)
    : undefined;
}

const QUANTITY_ORIGIN_CAPTIONS: Partial<Record<QuantitySource, string>> = {
  heard: 'you said',
  typed: 'typed',
  defaulted: 'assumed',
};

export function quantityOriginLabel(source: string | null | undefined): string | null {
  if (source == null) return null;
  return QUANTITY_ORIGIN_CAPTIONS[source as QuantitySource] ?? null;
}
