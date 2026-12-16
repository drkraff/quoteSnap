import { parseQuantitySource, quantityOriginLabel } from './quantity-source';

describe('parseQuantitySource', () => {
  it('accepts heard, typed, and defaulted', () => {
    expect(parseQuantitySource('heard')).toBe('heard');
    expect(parseQuantitySource('typed')).toBe('typed');
    expect(parseQuantitySource('defaulted')).toBe('defaulted');
  });

  it('drops a price-source label', () => {
    expect(parseQuantitySource('spoken')).toBeUndefined();
    expect(parseQuantitySource('known')).toBeUndefined();
    expect(parseQuantitySource(null)).toBeUndefined();
  });
});

describe('quantityOriginLabel', () => {
  it('names each quantity source and hides a missing one', () => {
    expect(quantityOriginLabel('heard')).toBe('you said');
    expect(quantityOriginLabel('typed')).toBe('typed');
    expect(quantityOriginLabel('defaulted')).toBe('assumed');
    expect(quantityOriginLabel(null)).toBeNull();
    expect(quantityOriginLabel(undefined)).toBeNull();
    expect(quantityOriginLabel('spoken')).toBeNull();
  });
});
