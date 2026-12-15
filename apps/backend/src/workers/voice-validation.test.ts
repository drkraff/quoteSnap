import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { customerUnitLabel } from '../catalog/units.js';
import {
  buildVoiceLineItems,
  filterUuidCatalogIds,
  parseSpokenUnitPriceCents,
  validateAndBuildLineItems,
  validateAndBuildLineItemsAsync,
} from './voice-validation.js';
import type { CatalogItemRow } from './voice-validation.js';
import type { AILineItem } from '../types/voice.js';

const catalog: CatalogItemRow[] = [
  { id: 'cat-1', name: 'Light Switch Replacement', unit_price_cents: 7500, unit: 'each' },
  { id: 'cat-2', name: 'Outlet Installation', unit_price_cents: 12000, unit: 'each' },
  { id: 'cat-3', name: 'Panel Upgrade', unit_price_cents: 250000, unit: 'each' },
];

describe('validateAndBuildLineItems', () => {
  it('accepts only items with valid catalog IDs when no adhoc name is present', () => {
    const aiItems: AILineItem[] = [
      { catalogItemId: 'cat-1', quantity: 2, confidence: 0.95 },
      { catalogItemId: 'FAKE-ID', quantity: 1, confidence: 0.80 },
      { catalogItemId: 'cat-2', quantity: 3, confidence: 0.70 },
    ];

    const { lineItems } = validateAndBuildLineItems(aiItems, catalog);

    assert.equal(lineItems.length, 2);
    assert.equal(lineItems[0]!.catalogItemId, 'cat-1');
    assert.equal(lineItems[1]!.catalogItemId, 'cat-2');
  });

  it('rejects unnamed items when none match catalog', () => {
    const aiItems: AILineItem[] = [
      { catalogItemId: 'nonexistent-1', quantity: 1, confidence: 0.90 },
      { catalogItemId: 'nonexistent-2', quantity: 2, confidence: 0.85 },
    ];

    const { lineItems, totalCents } = validateAndBuildLineItems(aiItems, catalog);

    assert.equal(lineItems.length, 0);
    assert.equal(totalCents, 0);
  });

  it('uses catalog prices, not AI-invented prices', () => {
    const aiItems: AILineItem[] = [
      { catalogItemId: 'cat-1', quantity: 1, confidence: 0.90 },
    ];

    const { lineItems } = validateAndBuildLineItems(aiItems, catalog);

    assert.equal(lineItems[0]!.unitPriceCents, 7500);
    assert.equal(lineItems[0]!.name, 'Light Switch Replacement');
    assert.equal(lineItems[0]!.priceSource, 'catalog');
  });

  it('preserves confidence scores from AI', () => {
    const aiItems: AILineItem[] = [
      { catalogItemId: 'cat-1', quantity: 1, confidence: 0.42 },
      { catalogItemId: 'cat-2', quantity: 2, confidence: 0.91 },
    ];

    const { lineItems } = validateAndBuildLineItems(aiItems, catalog);

    assert.equal(lineItems[0]!.confidence, 0.42);
    assert.equal(lineItems[1]!.confidence, 0.91);
  });

  it('calculates totalCents correctly', () => {
    const aiItems: AILineItem[] = [
      { catalogItemId: 'cat-1', quantity: 2, confidence: 0.95 },  // 2 * 7500 = 15000
      { catalogItemId: 'cat-2', quantity: 3, confidence: 0.70 },  // 3 * 12000 = 36000
    ];

    const { totalCents } = validateAndBuildLineItems(aiItems, catalog);
    assert.equal(totalCents, 51000);
  });

  it('handles empty AI items array', () => {
    const { lineItems, totalCents } = validateAndBuildLineItems([], catalog);

    assert.equal(lineItems.length, 0);
    assert.equal(totalCents, 0);
  });

  it('handles empty catalog (unnamed catalog IDs rejected)', () => {
    const aiItems: AILineItem[] = [
      { catalogItemId: 'cat-1', quantity: 1, confidence: 0.90 },
    ];

    const { lineItems } = validateAndBuildLineItems(aiItems, []);

    assert.equal(lineItems.length, 0);
  });

  it('preserves quantity from AI response', () => {
    const aiItems: AILineItem[] = [
      { catalogItemId: 'cat-3', quantity: 5, confidence: 0.88 },
    ];

    const { lineItems } = validateAndBuildLineItems(aiItems, catalog);

    assert.equal(lineItems[0]!.quantity, 5);
  });

  it('drops non-UUID AI catalog IDs without throwing', () => {
    const uuidCatalog: CatalogItemRow[] = [
      { id: '11111111-1111-4111-8111-111111111111', name: 'Breaker', unit_price_cents: 5000 },
    ];
    const aiItems: AILineItem[] = [
      { catalogItemId: 'not-a-uuid', quantity: 1, confidence: 0.9 },
      { catalogItemId: 'light switch', quantity: 2, confidence: 0.8 },
      { catalogItemId: '11111111-1111-4111-8111-111111111111', quantity: 1, confidence: 0.7 },
    ];

    const { lineItems, totalCents } = validateAndBuildLineItems(aiItems, uuidCatalog);

    assert.equal(lineItems.length, 1);
    assert.equal(lineItems[0]!.catalogItemId, '11111111-1111-4111-8111-111111111111');
    assert.equal(totalCents, 5000);
  });

  it('keeps a non-catalog spoken line as adhoc with null price', () => {
    const aiItems: AILineItem[] = [
      {
        name: 'Laminate kitchen cabinets',
        quantity: 14,
        unit: 'foot',
        confidence: 0.8,
      },
    ];

    const { lineItems, totalCents } = validateAndBuildLineItems(aiItems, catalog);

    assert.equal(lineItems.length, 1);
    assert.equal(lineItems[0]!.catalogItemId, null);
    assert.equal(lineItems[0]!.name, 'Laminate kitchen cabinets');
    assert.equal(lineItems[0]!.quantity, 14);
    assert.equal(lineItems[0]!.unit, 'foot');
    assert.equal(lineItems[0]!.unitPriceCents, null);
    assert.equal(lineItems[0]!.priceSource, 'unknown');
    assert.equal(totalCents, 0);
  });

  it('lets a spoken unit price win over catalog and rate-card', () => {
    const { lineItems } = validateAndBuildLineItems(
      [
        {
          catalogItemId: 'cat-1',
          name: 'Light Switch Replacement',
          quantity: 1,
          unit: 'each',
          spokenUnitPriceCents: 9900,
          confidence: 0.9,
        },
      ],
      catalog,
      { lookupRateCard: () => 12000 },
    );

    assert.equal(lineItems[0]!.catalogItemId, 'cat-1');
    assert.equal(lineItems[0]!.unitPriceCents, 9900);
    assert.equal(lineItems[0]!.priceSource, 'spoken');
  });

  it('fills learned cents on an exact rate-card hit for adhoc lines', () => {
    const { lineItems } = validateAndBuildLineItems(
      [
        {
          name: 'Laminate cabinets',
          quantity: 14,
          unit: 'foot',
          confidence: 0.75,
        },
      ],
      catalog,
      {
        trade: 'plumbing',
        lookupRateCard: ({ name, unit, trade }) => {
          assert.equal(name, 'Laminate cabinets');
          assert.equal(unit, 'foot');
          assert.equal(trade, 'plumbing');
          return 180000;
        },
      },
    );

    assert.equal(lineItems[0]!.catalogItemId, null);
    assert.equal(lineItems[0]!.unitPriceCents, 180000);
    assert.equal(lineItems[0]!.priceSource, 'learned');
  });

  it('keeps unknown adhoc prices null even if a lookup is missing', () => {
    const { lineItems, totalCents } = validateAndBuildLineItems(
      [{ name: 'Quartz countertop', quantity: 12, unit: 'foot', confidence: 0.7 }],
      catalog,
      { lookupRateCard: () => null },
    );

    assert.equal(lineItems[0]!.unitPriceCents, null);
    assert.equal(lineItems[0]!.priceSource, 'unknown');
    assert.equal(totalCents, 0);
  });

  it('does not invent a price from a non-spoken LLM field', () => {
    const aiItems = [
      {
        name: 'Mystery assembly',
        quantity: 1,
        unit: 'job',
        confidence: 0.5,
        unitPriceCents: 99999,
      },
    ] as unknown as AILineItem[];

    const { lineItems } = validateAndBuildLineItems(aiItems, catalog);
    assert.equal(lineItems[0]!.unitPriceCents, null);
    assert.equal(lineItems[0]!.priceSource, 'unknown');
  });

  it('computes labor from signup hourly on an hour line and leaves unknown materials blank', () => {
    const { lineItems, totalCents } = validateAndBuildLineItems(
      [
        { name: 'Labor', quantity: 2, unit: 'hour', confidence: 0.8 },
        { name: 'Quartz countertop', quantity: 12, unit: 'foot', confidence: 0.7 },
      ],
      [],
      { hourlyRateCents: 7500, markupPercent: 20 },
    );

    assert.equal(lineItems.length, 2);
    assert.equal(lineItems[0]!.unit, 'hour');
    assert.equal(lineItems[0]!.unitPriceCents, 7500);
    assert.equal(lineItems[0]!.priceSource, 'computed');
    assert.equal(lineItems[1]!.unitPriceCents, null);
    assert.equal(lineItems[1]!.priceSource, 'unknown');
    assert.equal(totalCents, 15000);
  });

  it('copies an optional spoken room name and does not invent one', () => {
    const { lineItems } = validateAndBuildLineItems(
      [
        { name: 'Cabinets', quantity: 14, unit: 'foot', confidence: 0.8, room: '  Kitchen  ' },
        { name: 'Breaker', quantity: 1, unit: 'each', confidence: 0.7 },
      ],
      [],
    );
    assert.equal(lineItems[0]!.roomName, 'Kitchen');
    assert.equal(lineItems[0]!.unitPriceCents, null);
    assert.equal(lineItems[1]!.roomName, null);
  });

  it('adds a Labor line from spokenHours when none exists, then computes hourly', () => {
    const { lineItems } = validateAndBuildLineItems(
      [{ name: 'Supplier run', quantity: 1, unit: 'job', confidence: 0.6 }],
      [],
      { hourlyRateCents: 12500, spokenHours: 2 },
    );

    const labor = lineItems.find((item) => item.unit === 'hour');
    assert.ok(labor);
    assert.equal(labor!.name, 'Labor');
    assert.equal(labor!.quantity, 2);
    assert.equal(labor!.catalogItemId, null);
    assert.equal(labor!.unitPriceCents, 12500);
    assert.equal(labor!.priceSource, 'computed');
    const material = lineItems.find((item) => item.name === 'Supplier run');
    assert.equal(material!.unitPriceCents, null);
    assert.equal(material!.priceSource, 'unknown');
  });

  it('does not invent labor when hourly is missing', () => {
    const { lineItems, totalCents } = validateAndBuildLineItems(
      [{ name: 'Labor', quantity: 2, unit: 'hour', confidence: 0.8 }],
      [],
      { hourlyRateCents: null },
    );
    assert.equal(lineItems[0]!.unitPriceCents, null);
    assert.equal(lineItems[0]!.priceSource, 'unknown');
    assert.equal(totalCents, 0);
  });

  it('computes material sell from spoken cost × markup and leaves labor on the hourly path', () => {
    const { lineItems, totalCents } = validateAndBuildLineItems(
      [
        { name: 'Labor', quantity: 2, unit: 'hour', confidence: 0.8 },
        {
          name: 'Copper pipe',
          quantity: 1,
          unit: 'each',
          spokenMaterialCostCents: 4000,
          confidence: 0.7,
        },
      ],
      [],
      { hourlyRateCents: 7500, markupPercent: 20 },
    );
    assert.equal(lineItems[0]!.unitPriceCents, 7500);
    assert.equal(lineItems[0]!.priceSource, 'computed');
    assert.equal(lineItems[1]!.unitPriceCents, 4800);
    assert.equal(lineItems[1]!.priceSource, 'computed');
    assert.equal(totalCents, 19800);
  });

  it('lets a spoken sell price win over cost × markup', () => {
    const { lineItems } = validateAndBuildLineItems(
      [
        {
          name: 'Copper pipe',
          quantity: 1,
          unit: 'each',
          spokenUnitPriceCents: 9900,
          spokenMaterialCostCents: 4000,
          confidence: 0.9,
        },
      ],
      [],
      { markupPercent: 20 },
    );
    assert.equal(lineItems[0]!.unitPriceCents, 9900);
    assert.equal(lineItems[0]!.priceSource, 'spoken');
  });

  it('does not invent a material price from markup without a cost', () => {
    const { lineItems } = validateAndBuildLineItems(
      [{ name: 'Copper pipe', quantity: 1, unit: 'each', confidence: 0.7 }],
      [],
      { markupPercent: 20 },
    );
    assert.equal(lineItems[0]!.unitPriceCents, null);
    assert.equal(lineItems[0]!.priceSource, 'unknown');
  });

  it('still maps catalog SKUs when mixed with adhoc lines', () => {
    const { lineItems } = validateAndBuildLineItems(
      [
        { catalogItemId: 'cat-2', quantity: 3, confidence: 0.91 },
        { name: 'Burnt kitchen box', quantity: 1, unit: 'each', confidence: 0.6 },
      ],
      catalog,
    );

    assert.equal(lineItems.length, 2);
    assert.equal(lineItems[0]!.catalogItemId, 'cat-2');
    assert.equal(lineItems[0]!.unitPriceCents, 12000);
    assert.equal(lineItems[0]!.priceSource, 'catalog');
    assert.equal(lineItems[1]!.catalogItemId, null);
    assert.equal(lineItems[1]!.name, 'Burnt kitchen box');
    assert.equal(lineItems[1]!.unitPriceCents, null);
  });
});

describe('validateAndBuildLineItemsAsync', () => {
  it('sets price_source for spoken $ > learned exact > labor×hourly > blank', async () => {
    const { lineItems, totalCents } = await validateAndBuildLineItemsAsync(
      [
        {
          name: 'Tear-out',
          quantity: 1,
          unit: 'job',
          spokenUnitPriceCents: 900,
          confidence: 0.9,
        },
        { name: 'Laminate cabinets', quantity: 14, unit: 'foot', confidence: 0.8 },
        { name: 'Labor', quantity: 2, unit: 'hour', confidence: 0.8 },
        { name: 'Mystery assembly', quantity: 1, unit: 'job', confidence: 0.4 },
      ],
      [],
      {
        trade: 'plumbing',
        hourlyRateCents: 7500,
        lookupRateCard: async ({ name, unit, trade }) => {
          assert.equal(trade, 'plumbing');
          if (name === 'Laminate cabinets' && unit === 'foot') {
            return 180000;
          }
          return null;
        },
      },
    );

    assert.equal(lineItems.length, 4);
    assert.equal(lineItems[0]!.catalogItemId, null);
    assert.equal(lineItems[0]!.unitPriceCents, 900);
    assert.equal(lineItems[0]!.priceSource, 'spoken');
    assert.equal(lineItems[1]!.unitPriceCents, 180000);
    assert.equal(lineItems[1]!.priceSource, 'learned');
    assert.equal(lineItems[2]!.unitPriceCents, 7500);
    assert.equal(lineItems[2]!.priceSource, 'computed');
    assert.equal(lineItems[3]!.unitPriceCents, null);
    assert.equal(lineItems[3]!.priceSource, 'unknown');
    assert.equal(totalCents, 900 + 14 * 180000 + 2 * 7500);
  });

  it('does not invent a SKU price when the empty catalog skips seed', async () => {
    const { lineItems, totalCents } = await validateAndBuildLineItemsAsync(
      [{ name: 'Burnt kitchen box', quantity: 1, unit: 'each', confidence: 0.6 }],
      [],
      { hourlyRateCents: 12500, markupPercent: 20 },
    );
    assert.equal(lineItems[0]!.catalogItemId, null);
    assert.equal(lineItems[0]!.unitPriceCents, null);
    assert.equal(lineItems[0]!.priceSource, 'unknown');
    assert.equal(totalCents, 0);
  });
});

describe('linear feet stay feet', () => {
  const sqftCable: CatalogItemRow = {
    id: 'cat-sq',
    name: 'Cable',
    unit_price_cents: 900,
    unit: 'sqft',
  };

  it('keeps 14 feet of cable in ft when the model says sqft', () => {
    const { lineItems } = validateAndBuildLineItems(
      [{ name: 'Cable', quantity: 14, unit: 'sqft', spokenUnitPriceCents: 450, confidence: 0.8 }],
      [],
      {
        transcript: '14 feet of cable at $4.50 a foot',
        lookupRateCard: () => 1200,
      },
    );
    assert.equal(lineItems[0]!.quantity, 14);
    assert.equal(lineItems[0]!.unit, 'foot');
    assert.equal(customerUnitLabel(lineItems[0]!.unit), 'ft');
    assert.equal(lineItems[0]!.unitPriceCents, 450);
    assert.equal(lineItems[0]!.priceSource, 'spoken');
  });

  it('does not let a square-foot catalog row replace a spoken foot unit', () => {
    const spokenFoot = validateAndBuildLineItems(
      [{
        catalogItemId: 'cat-sq',
        name: 'Cable',
        quantity: 14,
        unit: 'foot',
        spokenUnitPriceCents: 450,
        confidence: 0.9,
      }],
      [sqftCable],
      { transcript: '14 feet of cable', lookupRateCard: () => 1200 },
    );
    assert.equal(spokenFoot.lineItems[0]!.catalogItemId, 'cat-sq');
    assert.equal(spokenFoot.lineItems[0]!.unit, 'foot');
    assert.equal(customerUnitLabel(spokenFoot.lineItems[0]!.unit), 'ft');
    assert.equal(spokenFoot.lineItems[0]!.unitPriceCents, 450);
    assert.equal(spokenFoot.lineItems[0]!.priceSource, 'spoken');

    const modelSqft = validateAndBuildLineItems(
      [{
        catalogItemId: 'cat-sq',
        name: 'Cable',
        quantity: 14,
        unit: 'sqft',
        confidence: 0.8,
      }],
      [sqftCable],
      { transcript: '14 ft of cable' },
    );
    assert.equal(modelSqft.lineItems[0]!.unit, 'foot');
    assert.equal(customerUnitLabel(modelSqft.lineItems[0]!.unit), 'ft');
  });

  it('leaves a real square-foot line alone and does not retag each', () => {
    const flooring = validateAndBuildLineItems(
      [{ name: 'Flooring', quantity: 200, unit: 'sqft', confidence: 0.8 }],
      [],
      { transcript: '200 square feet of flooring' },
    );
    assert.equal(flooring.lineItems[0]!.unit, 'sqft');
    assert.equal(customerUnitLabel(flooring.lineItems[0]!.unit), 'sq ft');

    const mixed = buildVoiceLineItems(
      [
        { name: 'Cable', quantity: 14, unit: 'sqft', confidence: 0.8 },
        { name: 'Outlet', quantity: 1, unit: 'each', confidence: 0.8 },
      ],
      [],
      '14 feet of cable and one outlet',
    );
    assert.equal(mixed[0]!.unit, 'foot');
    assert.equal(mixed[1]!.unit, 'each');
  });
});

describe('buildVoiceLineItems', () => {
  it('does not copy an unknown catalog UUID onto an adhoc name', () => {
    const built = buildVoiceLineItems(
      [{ catalogItemId: 'not-in-catalog', name: 'Haul-away', quantity: 1, unit: 'job', confidence: 0.4 }],
      catalog,
    );
    assert.equal(built[0]!.catalogItemId, null);
    assert.equal(built[0]!.name, 'Haul-away');
    assert.equal(built[0]!.spokenUnitPriceCents, null);
    assert.equal(built[0]!.spokenMaterialCostCents, null);
  });

  it('copies a spoken material cost without treating it as a sell price', () => {
    const built = buildVoiceLineItems(
      [
        {
          name: 'Copper pipe',
          quantity: 1,
          unit: 'each',
          spokenMaterialCostCents: 4000,
          confidence: 0.7,
        },
      ],
      catalog,
    );
    assert.equal(built[0]!.spokenMaterialCostCents, 4000);
    assert.equal(built[0]!.spokenUnitPriceCents, null);
  });
});

describe('parseSpokenUnitPriceCents', () => {
  it('accepts positive integer cents only', () => {
    assert.equal(parseSpokenUnitPriceCents(850), 850);
    assert.equal(parseSpokenUnitPriceCents(null), null);
    assert.equal(parseSpokenUnitPriceCents(8.5), null);
    assert.equal(parseSpokenUnitPriceCents(0), null);
    assert.equal(parseSpokenUnitPriceCents(-1), null);
    assert.equal(parseSpokenUnitPriceCents(2_147_483_648), null);
    assert.equal(parseSpokenUnitPriceCents(2_147_483_647), 2_147_483_647);
  });
});

describe('voice lines that must fit a Postgres integer', () => {
  it('treats an unstorable spoken quantity as garbage and keeps a storable price', () => {
    const { lineItems, totalCents } = validateAndBuildLineItems(
      [{ name: 'Switch', quantity: 3_000_000_000, spokenUnitPriceCents: 4500, confidence: 0.9 }],
      [],
    );
    assert.equal(lineItems.length, 1);
    assert.equal(lineItems[0]!.quantity, 1);
    assert.equal(lineItems[0]!.unitPriceCents, 4500);
    assert.equal(lineItems[0]!.priceSource, 'spoken');
    assert.equal(totalCents, 4500);
  });

  it('blanks a spoken price whose extension cannot be stored and does not invent a smaller price', () => {
    const { lineItems, totalCents } = validateAndBuildLineItems(
      [{ name: 'Pipe', quantity: 100_000, unit: 'foot', spokenUnitPriceCents: 100_000, confidence: 0.8 }],
      [],
    );
    assert.equal(lineItems.length, 1);
    assert.equal(lineItems[0]!.quantity, 100_000);
    assert.equal(lineItems[0]!.unitPriceCents, null);
    assert.equal(lineItems[0]!.priceSource, 'unknown');
    assert.equal(totalCents, 0);
  });

  it('keeps earlier lines when a later extension would overflow the quote total', () => {
    const { lineItems, totalCents } = validateAndBuildLineItems(
      [
        { name: 'Panel A', quantity: 1, spokenUnitPriceCents: 1_500_000_000, confidence: 0.9 },
        { name: 'Panel B', quantity: 1, spokenUnitPriceCents: 1_500_000_000, confidence: 0.9 },
      ],
      [],
    );
    assert.equal(lineItems[0]!.unitPriceCents, 1_500_000_000);
    assert.equal(lineItems[0]!.priceSource, 'spoken');
    assert.equal(lineItems[1]!.unitPriceCents, null);
    assert.equal(lineItems[1]!.priceSource, 'unknown');
    assert.equal(totalCents, 1_500_000_000);
  });

  it('does not synthesize a labor line from hours that cannot be stored as a quantity', () => {
    const { lineItems, totalCents } = validateAndBuildLineItems([], [], {
      spokenHours: 3_000_000_000,
      hourlyRateCents: 8500,
    });
    assert.equal(lineItems.length, 0);
    assert.equal(totalCents, 0);
  });
});

describe('voice quantity source', () => {
  it('stores heard for a spoken count and defaulted when the quantity was filled in', () => {
    const { lineItems } = validateAndBuildLineItems(
      [
        { name: 'Sockets', quantity: 3, unit: 'each', confidence: 0.9, quantitySpoken: true },
        { name: 'Cable', quantity: 1, unit: 'job', confidence: 0.9, quantitySpoken: false },
        { name: 'Outlet', quantity: 1, unit: 'each', confidence: 0.9 },
      ],
      [],
    );
    assert.equal(lineItems.find((line) => line.name === 'Sockets')?.quantitySource, 'heard');
    assert.equal(lineItems.find((line) => line.name === 'Cable')?.quantitySource, 'defaulted');
    assert.equal(lineItems.find((line) => line.name === 'Outlet')?.quantitySource, 'heard');

    const hours = validateAndBuildLineItems([], [], { spokenHours: 2 });
    assert.equal(hours.lineItems[0]?.name, 'Labor');
    assert.equal(hours.lineItems[0]?.quantity, 2);
    assert.equal(hours.lineItems[0]?.quantitySource, 'heard');
  });
});

describe('filterUuidCatalogIds', () => {
  it('keeps only UUID-shaped IDs so Postgres uuid = ANY() will not crash', () => {
    const ids = [
      '11111111-1111-4111-8111-111111111111',
      'not-a-uuid',
      'light switch',
      '22222222-2222-4222-8222-222222222222',
      '',
    ];

    assert.deepEqual(filterUuidCatalogIds(ids), [
      '11111111-1111-4111-8111-111111111111',
      '22222222-2222-4222-8222-222222222222',
    ]);
  });

  it('returns an empty array when every ID is invalid', () => {
    assert.deepEqual(filterUuidCatalogIds(['nope', 'also-nope']), []);
  });
});
