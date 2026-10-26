import * as fc from 'fast-check';
import { quoteVatTotals, vatCents } from '../money/vat';
import { recalculateTotal, type LineItem } from '../utils/line-items';
import { computeMaterialSellCents } from './material-markup';
import {
  lineAmountCents,
  parseOptionGroupId,
  selectedOptionTotalCents,
} from './option-groups';

const SIGNED_32BIT_MAX = 2_147_483_647;
const GROUP_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const GROUP_B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

type MoneyLine = {
  quantity?: number | null;
  unitPriceCents?: number | null;
  optionGroupId?: string | null;
  optionRole?: string | null;
};

function specLineAmountCents(item: {
  quantity?: number | null;
  unitPriceCents?: number | null;
}): number {
  const qty = item.quantity;
  const cents = item.unitPriceCents;
  if (typeof qty !== 'number' || !Number.isFinite(qty) || qty <= 0) {
    return 0;
  }
  if (typeof cents !== 'number' || !Number.isFinite(cents) || cents <= 0) {
    return 0;
  }
  return Math.round(qty * cents);
}

function specSelectedTotal(items: readonly MoneyLine[] | null | undefined): number {
  if (!Array.isArray(items) || items.length === 0) {
    return 0;
  }
  const order: string[] = [];
  const members = new Map<string, number[]>();
  items.forEach((item, index) => {
    const id = parseOptionGroupId(item.optionGroupId);
    if (!id) {
      return;
    }
    const bucket = members.get(id);
    if (bucket) {
      bucket.push(index);
      return;
    }
    members.set(id, [index]);
    order.push(id);
  });
  let sum = 0;
  const counted = new Set<number>();
  for (const id of order) {
    const indexes = members.get(id);
    if (!indexes || indexes.length === 0) {
      continue;
    }
    let baseIndex: number | undefined;
    for (const index of indexes) {
      if (items[index]?.optionRole === 'base') {
        baseIndex = index;
        break;
      }
    }
    const selected = baseIndex ?? indexes[0];
    if (selected === undefined) {
      continue;
    }
    const item = items[selected];
    if (!item) {
      continue;
    }
    sum += specLineAmountCents(item);
    counted.add(selected);
  }
  items.forEach((item, index) => {
    if (counted.has(index)) {
      return;
    }
    if (parseOptionGroupId(item.optionGroupId)) {
      return;
    }
    if (item.optionRole === 'alt') {
      return;
    }
    sum += specLineAmountCents(item);
  });
  return sum;
}

const amountArb: fc.Arbitrary<number | null> = fc.oneof(
  { weight: 4, arbitrary: fc.integer({ min: 0, max: 20_000 }) },
  { weight: 2, arbitrary: fc.constant(0.5) },
  {
    weight: 1,
    arbitrary: fc.double({ min: -10, max: 1_000, noNaN: true, noDefaultInfinity: true }),
  },
  { weight: 1, arbitrary: fc.constant(0) },
  { weight: 1, arbitrary: fc.constant(-1) },
  { weight: 1, arbitrary: fc.constant(Number.NaN) },
  { weight: 1, arbitrary: fc.constant(Number.POSITIVE_INFINITY) },
  { weight: 1, arbitrary: fc.constant(null) },
);

const roleArb: fc.Arbitrary<string | null | undefined> = fc.oneof(
  fc.constant('base'),
  fc.constant('alt'),
  fc.constant(null),
  fc.constant(undefined),
  fc.constant('selected'),
);

function groupIdArb(groupIds: readonly string[]): fc.Arbitrary<string | null> {
  const [first, ...rest] = groupIds;
  if (!first) {
    return fc.constant(null);
  }
  return fc.oneof(
    fc.constantFrom(first, ...rest),
    fc.constant(null),
    fc.constant('not-a-uuid'),
    fc.constant(''),
  );
}

const lineItemsArb: fc.Arbitrary<MoneyLine[]> = fc
  .array(fc.uuid(), { minLength: 1, maxLength: 3 })
  .chain((groupIds) =>
    fc.array(
      fc.record({
        quantity: amountArb,
        unitPriceCents: amountArb,
        optionGroupId: groupIdArb(groupIds),
        optionRole: roleArb,
      }),
      { minLength: 0, maxLength: 8 },
    ),
  );

const lineItemRoleArb: fc.Arbitrary<'base' | 'alt' | undefined> = fc.oneof(
  fc.constant<'base' | 'alt' | undefined>('base'),
  fc.constant<'base' | 'alt' | undefined>('alt'),
  fc.constant<'base' | 'alt' | undefined>(undefined),
);

const mobileLinesArb: fc.Arbitrary<LineItem[]> = fc
  .array(fc.uuid(), { minLength: 1, maxLength: 3 })
  .chain((groupIds) => {
    const [first, ...rest] = groupIds;
    const groupArb = first
      ? fc.oneof(fc.constantFrom(first, ...rest), fc.constant(undefined))
      : fc.constant(undefined);
    return fc.array(
      fc.record({
        catalogItemId: fc.constant(''),
        name: fc.constant('Line'),
        quantity: fc.oneof(fc.integer({ min: 0, max: 20 }), fc.constant(0.5), fc.constant(Number.NaN)),
        unitPriceCents: fc.oneof(
          fc.integer({ min: 0, max: 20_000 }),
          fc.constant<number | null>(null),
          fc.constant<number | null>(0),
        ),
        optionGroupId: groupArb,
        optionRole: lineItemRoleArb,
      }),
      { minLength: 0, maxLength: 8 },
    );
  });

const baseBeatsAlt: LineItem[] = [
  {
    catalogItemId: '',
    name: 'Alt',
    quantity: 2,
    unitPriceCents: 100,
    optionGroupId: GROUP_A,
    optionRole: 'alt',
  },
  {
    catalogItemId: '',
    name: 'Base',
    quantity: 1,
    unitPriceCents: 500,
    optionGroupId: GROUP_A,
    optionRole: 'base',
  },
  {
    catalogItemId: '',
    name: 'Only',
    quantity: 1,
    unitPriceCents: 40,
    optionGroupId: GROUP_B,
    optionRole: 'alt',
  },
  {
    catalogItemId: '',
    name: 'Loose',
    quantity: 4,
    unitPriceCents: 25,
  },
  {
    catalogItemId: '',
    name: 'Spare',
    quantity: 1,
    unitPriceCents: 15,
    optionRole: 'alt',
  },
];

const noBase: LineItem[] = [
  {
    catalogItemId: '',
    name: 'First',
    quantity: 2,
    unitPriceCents: 80,
    optionGroupId: GROUP_A,
    optionRole: 'alt',
  },
  {
    catalogItemId: '',
    name: 'Second',
    quantity: 1,
    unitPriceCents: 999,
    optionGroupId: GROUP_A,
    optionRole: 'alt',
  },
];

const blanks: MoneyLine[] = [
  { quantity: 0.5, unitPriceCents: 100 },
  { quantity: null, unitPriceCents: 100 },
  { quantity: 1, unitPriceCents: 0 },
  { quantity: 1, unitPriceCents: Number.NaN },
  { quantity: 0, unitPriceCents: 50 },
  { quantity: -2, unitPriceCents: 50 },
];

const halfCent: LineItem[] = [
  { catalogItemId: '', name: 'Half', quantity: 0.5, unitPriceCents: 3 },
  { catalogItemId: '', name: 'One and a half', quantity: 1.5, unitPriceCents: 10 },
];

describe('line totals', () => {
  it('rounds a positive quantity times cents and treats blank or non-positive money as zero', () => {
    expect(specLineAmountCents({ quantity: 0.5, unitPriceCents: 3 })).toBe(2);
    expect(lineAmountCents({ quantity: 0.5, unitPriceCents: 3 })).toBe(2);
    expect(specLineAmountCents({ quantity: null, unitPriceCents: 100 })).toBe(0);
    expect(lineAmountCents({ quantity: null, unitPriceCents: 100 })).toBe(0);
    expect(specLineAmountCents({ quantity: 1, unitPriceCents: Number.NaN })).toBe(0);
    expect(lineAmountCents({ quantity: 1, unitPriceCents: Number.NaN })).toBe(0);
    expect(specSelectedTotal(baseBeatsAlt)).toBe(640);
    expect(selectedOptionTotalCents(baseBeatsAlt)).toBe(640);
    expect(recalculateTotal(baseBeatsAlt)).toBe(640);
    expect(specSelectedTotal(noBase)).toBe(160);
    expect(selectedOptionTotalCents(noBase)).toBe(160);
    expect(recalculateTotal(noBase)).toBe(160);
    expect(specSelectedTotal(blanks)).toBe(50);
    expect(selectedOptionTotalCents(blanks)).toBe(50);
    expect(specSelectedTotal(halfCent)).toBe(17);
    expect(selectedOptionTotalCents(halfCent)).toBe(17);
    expect(recalculateTotal(halfCent)).toBe(17);
    expect(selectedOptionTotalCents(null)).toBe(0);
    expect(specSelectedTotal(null)).toBe(0);

    fc.assert(
      fc.property(lineItemsArb, (items) => {
        for (const item of items) {
          expect(lineAmountCents(item)).toBe(specLineAmountCents(item));
        }
      }),
      { examples: [[baseBeatsAlt], [noBase], [blanks], [halfCent], [[]]] },
    );

    fc.assert(
      fc.property(lineItemsArb, (items) => {
        expect(selectedOptionTotalCents(items)).toBe(specSelectedTotal(items));
      }),
      { examples: [[baseBeatsAlt], [noBase], [blanks], [halfCent], [[]]] },
    );

    fc.assert(
      fc.property(mobileLinesArb, (items) => {
        expect(recalculateTotal(items)).toBe(selectedOptionTotalCents(items));
        expect(selectedOptionTotalCents(items)).toBe(specSelectedTotal(items));
      }),
      { examples: [[baseBeatsAlt], [noBase], [halfCent], [[]]] },
    );
  });
});

describe('vat', () => {
  it('adds half-up tax once to the stored subtotal', () => {
    expect(vatCents(11_500, 18)).toBe(2070);
    const eighteen = quoteVatTotals(11_500, 18);
    expect(eighteen?.subtotalCents).toBe(11_500);
    expect(eighteen?.vatCents).toBe(2070);
    expect(eighteen?.totalCents).toBe(13_570);

    expect(vatCents(112_500, 8.25)).toBe(9281);
    const eight = quoteVatTotals(112_500, 8.25);
    expect(eight?.subtotalCents).toBe(112_500);
    expect(eight?.vatCents).toBe(9281);
    expect(eight?.totalCents).toBe(121_781);

    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 1_000_000_000 }),
        fc.integer({ min: 0, max: 100_000 }),
        (subtotal, milli) => {
          const product = subtotal * milli;
          if (!Number.isSafeInteger(product)) {
            return true;
          }
          const vat = Math.floor((product + 50_000) / 100_000);
          const total = subtotal + vat;
          if (vat > SIGNED_32BIT_MAX || total > SIGNED_32BIT_MAX) {
            return true;
          }
          const percent = milli / 1000;
          expect(vatCents(subtotal, percent)).toBe(vat);
          const totals = quoteVatTotals(subtotal, percent);
          expect(totals?.subtotalCents).toBe(subtotal);
          expect(totals?.vatCents).toBe(vat);
          expect(totals?.totalCents).toBe(subtotal + vat);
        },
      ),
      { examples: [[11_500, 18_000], [112_500, 8_250]] },
    );
  });
});

describe('material markup', () => {
  it('sells material cost with half-up integer cents', () => {
    expect(computeMaterialSellCents(50, 15)).toBe(58);
    expect(Math.round(50 * (1 + 15 / 100))).not.toBe(58);
    expect(computeMaterialSellCents(null, 15)).toBeNull();
    expect(computeMaterialSellCents(50, null)).toBeNull();
    expect(computeMaterialSellCents(null, null)).toBeNull();

    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 10_000_000 }),
        fc.integer({ min: 0, max: 100 }),
        (cost, markup) => {
          const numerator = cost * (100 + markup) + 50;
          if (!Number.isSafeInteger(numerator)) {
            return true;
          }
          const integerSell = Math.floor(numerator / 100);
          if (integerSell <= 0 || integerSell > SIGNED_32BIT_MAX) {
            return true;
          }
          expect(computeMaterialSellCents(cost, markup)).toBe(integerSell);
          const floatSell = Math.round(cost * (1 + markup / 100));
          if (floatSell !== integerSell) {
            expect(computeMaterialSellCents(cost, markup)).toBe(integerSell);
          }
        },
      ),
      { examples: [[50, 15]] },
    );
  });
});
