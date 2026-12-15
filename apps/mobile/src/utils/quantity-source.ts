export const QUANTITY_SOURCES = ['heard', 'typed', 'defaulted'] as const;

export type QuantitySource = (typeof QUANTITY_SOURCES)[number];

export function parseQuantitySource(value: unknown): QuantitySource | undefined {
  if (typeof value !== 'string') return undefined;
  return (QUANTITY_SOURCES as readonly string[]).includes(value)
    ? (value as QuantitySource)
    : undefined;
}

export function quantityOriginLabel(source: string | null | undefined): string | null {
  switch (source) {
    case 'heard':
      return 'heard';
    case 'typed':
      return 'typed';
    case 'defaulted':
      return 'defaulted';
    default:
      return null;
  }
}
