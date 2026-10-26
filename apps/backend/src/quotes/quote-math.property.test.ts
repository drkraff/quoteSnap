import assert from "node:assert/strict";
import { describe, it } from "node:test";
import * as fc from "fast-check";
import { VALID_UNITS } from "../catalog/units.js";
import { quoteVatTotals, vatCents } from "../money/vat.js";
import { computeMaterialSellCents } from "../workers/voice-price-attach.js";
import { buildVoiceLineItems } from "../workers/voice-validation.js";
import { coerceStoredQuantity, isStorableHours } from "./integer-money.js";
import {
  lineAmountCents,
  parseOptionGroupId,
  selectedOptionTotalCents,
} from "./option-groups.js";
import { parseQuantity, totalCentsFromLineItems } from "./quote-write.js";

const SIGNED_32BIT_MAX = 2_147_483_647;
const GROUP_A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const GROUP_B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";

type MoneyLine = {
  quantity?: number | null;
  unitPriceCents?: number | null;
  optionGroupId?: string | null;
  optionRole?: string | null;
};

type PricedLine = {
  quantity: number;
  unitPriceCents: number;
  optionGroupId?: string | null;
  optionRole?: string | null;
};

function specLineAmountCents(item: {
  quantity?: number | null;
  unitPriceCents?: number | null;
}): number {
  const qty = item.quantity;
  const cents = item.unitPriceCents;
  if (typeof qty !== "number" || !Number.isFinite(qty) || qty <= 0) {
    return 0;
  }
  if (typeof cents !== "number" || !Number.isFinite(cents) || cents <= 0) {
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
      if (items[index]?.optionRole === "base") {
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
    if (item.optionRole === "alt") {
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
  fc.constant("base"),
  fc.constant("alt"),
  fc.constant(null),
  fc.constant(undefined),
  fc.constant("selected"),
);

function groupIdArb(groupIds: readonly string[]): fc.Arbitrary<string | null> {
  const [first, ...rest] = groupIds;
  if (!first) {
    return fc.constant(null);
  }
  return fc.oneof(
    fc.constantFrom(first, ...rest),
    fc.constant(null),
    fc.constant("not-a-uuid"),
    fc.constant(""),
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

const pricedNumberArb: fc.Arbitrary<number> = fc.oneof(
  fc.integer({ min: -5, max: 20_000 }),
  fc.constant(0.5),
  fc.constant(0),
  fc.constant(Number.NaN),
);

const pricedItemsArb: fc.Arbitrary<PricedLine[]> = fc
  .array(fc.uuid(), { minLength: 1, maxLength: 3 })
  .chain((groupIds) =>
    fc.array(
      fc.record({
        quantity: pricedNumberArb,
        unitPriceCents: pricedNumberArb,
        optionGroupId: groupIdArb(groupIds),
        optionRole: roleArb,
      }),
      { minLength: 0, maxLength: 8 },
    ),
  );

const baseBeatsAlt: MoneyLine[] = [
  { quantity: 2, unitPriceCents: 100, optionGroupId: GROUP_A, optionRole: "alt" },
  { quantity: 1, unitPriceCents: 500, optionGroupId: GROUP_A, optionRole: "base" },
  { quantity: 1, unitPriceCents: 40, optionGroupId: GROUP_B, optionRole: "alt" },
  { quantity: 4, unitPriceCents: 25 },
  { quantity: 1, unitPriceCents: 15, optionRole: "alt" },
];

const noBase: MoneyLine[] = [
  { quantity: 2, unitPriceCents: 80, optionGroupId: GROUP_A, optionRole: "alt" },
  { quantity: 1, unitPriceCents: 999, optionGroupId: GROUP_A, optionRole: "alt" },
];

const blanks: MoneyLine[] = [
  { quantity: 0.5, unitPriceCents: 100 },
  { quantity: null, unitPriceCents: 100 },
  { quantity: 1, unitPriceCents: 0 },
  { quantity: 1, unitPriceCents: Number.NaN },
  { quantity: 0, unitPriceCents: 50 },
  { quantity: -2, unitPriceCents: 50 },
];

const halfCent: MoneyLine[] = [
  { quantity: 0.5, unitPriceCents: 3 },
  { quantity: 1.5, unitPriceCents: 10 },
];

describe("line totals", () => {
  it("rounds a positive quantity times cents and treats blank or non-positive money as zero", () => {
    assert.equal(specLineAmountCents({ quantity: 0.5, unitPriceCents: 3 }), 2);
    assert.equal(lineAmountCents({ quantity: 0.5, unitPriceCents: 3 }), 2);
    assert.equal(specLineAmountCents({ quantity: null, unitPriceCents: 100 }), 0);
    assert.equal(lineAmountCents({ quantity: null, unitPriceCents: 100 }), 0);
    assert.equal(specLineAmountCents({ quantity: 1, unitPriceCents: Number.NaN }), 0);
    assert.equal(lineAmountCents({ quantity: 1, unitPriceCents: Number.NaN }), 0);
    assert.equal(specSelectedTotal(baseBeatsAlt), 640);
    assert.equal(selectedOptionTotalCents(baseBeatsAlt), 640);
    assert.equal(specSelectedTotal(noBase), 160);
    assert.equal(selectedOptionTotalCents(noBase), 160);
    assert.equal(specSelectedTotal(blanks), 50);
    assert.equal(selectedOptionTotalCents(blanks), 50);
    assert.equal(specSelectedTotal(halfCent), 17);
    assert.equal(selectedOptionTotalCents(halfCent), 17);
    assert.equal(selectedOptionTotalCents(null), 0);
    assert.equal(specSelectedTotal(null), 0);

    fc.assert(
      fc.property(lineItemsArb, (items) => {
        for (const item of items) {
          assert.equal(lineAmountCents(item), specLineAmountCents(item));
        }
      }),
      { examples: [[baseBeatsAlt], [noBase], [blanks], [halfCent], [[]]] },
    );

    fc.assert(
      fc.property(lineItemsArb, (items) => {
        assert.equal(selectedOptionTotalCents(items), specSelectedTotal(items));
      }),
      { examples: [[baseBeatsAlt], [noBase], [blanks], [halfCent], [[]]] },
    );
  });

  it("stores the same selected total the line items already sum to", () => {
    const pricedBase = baseBeatsAlt as PricedLine[];
    const pricedNoBase = noBase as PricedLine[];
    assert.equal(totalCentsFromLineItems(pricedBase), selectedOptionTotalCents(pricedBase));
    assert.equal(totalCentsFromLineItems(pricedNoBase), selectedOptionTotalCents(pricedNoBase));

    fc.assert(
      fc.property(pricedItemsArb, (items) => {
        assert.equal(totalCentsFromLineItems(items), selectedOptionTotalCents(items));
      }),
      { examples: [[pricedBase], [pricedNoBase], [[]]] },
    );
  });
});

describe("vat", () => {
  it("adds half-up tax once to the stored subtotal", () => {
    assert.equal(vatCents(11_500, 18), 2070);
    const eighteen = quoteVatTotals(11_500, 18);
    assert.equal(eighteen?.subtotalCents, 11_500);
    assert.equal(eighteen?.vatCents, 2070);
    assert.equal(eighteen?.totalCents, 13_570);

    assert.equal(vatCents(112_500, 8.25), 9281);
    const eight = quoteVatTotals(112_500, 8.25);
    assert.equal(eight?.subtotalCents, 112_500);
    assert.equal(eight?.vatCents, 9281);
    assert.equal(eight?.totalCents, 121_781);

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
          assert.equal(vatCents(subtotal, percent), vat);
          const totals = quoteVatTotals(subtotal, percent);
          assert.equal(totals?.subtotalCents, subtotal);
          assert.equal(totals?.vatCents, vat);
          assert.equal(totals?.totalCents, subtotal + vat);
        },
      ),
      { examples: [[11_500, 18_000], [112_500, 8_250]] },
    );
  });
});

describe("material markup", () => {
  it("sells material cost with half-up integer cents", () => {
    assert.equal(computeMaterialSellCents(50, 15), 58);
    assert.notEqual(Math.round(50 * (1 + 15 / 100)), 58);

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
          assert.equal(computeMaterialSellCents(cost, markup), integerSell);
          const floatSell = Math.round(cost * (1 + markup / 100));
          if (floatSell !== integerSell) {
            assert.equal(computeMaterialSellCents(cost, markup), integerSell);
          }
        },
      ),
      { examples: [[50, 15]] },
    );
  });
});

describe("quantity", () => {
  it("keeps half an hour as 0.5 and does not parse a quantity string", () => {
    assert.equal(coerceStoredQuantity(0.5), 0.5);
    assert.equal(isStorableHours(0.5), true);
    assert.equal(coerceStoredQuantity("0.5"), 1);
    assert.equal(isStorableHours("0.5"), false);
    assert.equal(coerceStoredQuantity("1"), 1);
    assert.equal(coerceStoredQuantity(null), 1);
    assert.deepEqual(parseQuantity(0.5), { ok: true, quantity: 0.5 });
    const half = parseQuantity(0.5);
    assert.equal(half.ok, true);
    if (half.ok) {
      assert.deepEqual(parseQuantity(half.quantity), half);
    }

    fc.assert(
      fc.property(fc.oneof(fc.string({ maxLength: 24 }), fc.constant(null)), (value) => {
        assert.equal(coerceStoredQuantity(value), 1);
      }),
      { examples: [["0.5"], ["1"], [null]] },
    );

    fc.assert(
      fc.property(fc.integer({ min: 1, max: 100_000 }), (n) => {
        const value = n / 100;
        const first = parseQuantity(value);
        assert.equal(first.ok, true);
        if (!first.ok) {
          return;
        }
        assert.equal(first.quantity, Math.round(value * 100) / 100);
        assert.equal(isStorableHours(first.quantity), true);
        assert.deepEqual(parseQuantity(first.quantity), first);
      }),
      { examples: [[50], [1], [100_000]] },
    );

    fc.assert(
      fc.property(fc.constantFrom(...VALID_UNITS), (unit) => {
        const lines = buildVoiceLineItems([{ name: "Cable", quantity: 0.5, unit }], []);
        assert.equal(lines.length, 1);
        assert.equal(lines[0]?.quantity, unit === "hour" ? 0.5 : 1);
      }),
      { examples: [["hour"], ["each"], ["job"]] },
    );
  });
});
