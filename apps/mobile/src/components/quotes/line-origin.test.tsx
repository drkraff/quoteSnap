import React from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';

jest.mock('../../db', () => ({
  database: {
    write: jest.fn(),
    get: jest.fn(),
  },
}));

jest.mock('@expo/vector-icons', () => {
  const React = require('react');
  const { Text } = require('react-native');
  return {
    Ionicons: (props: { name?: string }) => React.createElement(Text, props, props.name ?? ''),
  };
});

import { useAuthStore } from '../../store/auth-store';
import { LineItemRow } from './line-item-row';

type HostChild = string | HostNode | (HostChild | string | HostNode)[] | null;

type HostNode = {
  children?: HostChild;
};

function texts(tree: unknown): string[] {
  const found: string[] = [];
  function walk(node: HostChild): void {
    if (node == null) return;
    if (typeof node === 'string') {
      found.push(node);
      return;
    }
    if (Array.isArray(node)) {
      node.forEach(walk);
      return;
    }
    walk(node.children ?? null);
  }
  walk(tree as HostChild);
  return found;
}

function row(
  name: string,
  priceSource: string | null,
  unitPriceCents: number | null,
  quantitySource: string | null,
  confidence?: 'review' | 'needs_input',
): string[] {
  let mounted: ReactTestRenderer;
  act(() => {
    mounted = create(
      <LineItemRow
        name={name}
        quantity={quantitySource === 'typed' ? 2 : 1}
        unit="each"
        unitPriceCents={unitPriceCents}
        priceSource={priceSource}
        quantitySource={quantitySource}
        confidence={confidence}
        onNameCommit={jest.fn()}
        onQuantityCommit={jest.fn()}
        onUnitPriceCommit={jest.fn()}
        onPriceDetails={jest.fn()}
        onDelete={jest.fn()}
      />,
    );
  });
  return texts(mounted!.toJSON());
}

describe('draft line origin captions', () => {
  beforeAll(() => {
    useAuthStore.setState({
      contractor: {
        id: 'c1',
        email: 'ada@example.com',
        displayName: 'Ada',
        trade: 'electrical',
        hourlyRateCents: 7500,
        countryCode: 'US',
        currencyCode: 'USD',
        unitSystem: 'imperial',
        vatPercent: 0,
      },
    } as never);
  });

  it('shows each price source and each quantity source under the numbers', () => {
    expect(row('Kitchen faucet', 'spoken', 8500, 'heard')).toEqual(
      expect.arrayContaining(['Kitchen faucet', 'you said']),
    );
    expect(row('Hourly labor', 'computed', 7500, 'defaulted')).toEqual(
      expect.arrayContaining(['your rate', 'assumed']),
    );
    expect(row('Catalog outlet', 'catalog', 17500, 'heard')).toEqual(
      expect.arrayContaining(['catalog', 'you said']),
    );
    expect(row('Rate card socket', 'learned', 5200, 'heard')).toEqual(
      expect.arrayContaining(['rate card', 'you said']),
    );
    const typed = row('Typed disposal', 'known', 4000, 'typed');
    expect(typed.filter((text) => text === 'typed')).toHaveLength(2);
    const blank = row('Blank valve', 'unknown', null, 'heard', 'needs_input');
    expect(blank).toEqual(expect.arrayContaining(['you said', 'Needs Input', 'Price needed']));
    expect(blank.filter((text) => text === 'needs price')).toEqual([]);
    expect(blank.filter((text) => text === 'typed')).toEqual([]);
  });

  it('keeps Review and leaves a filled price with no source untagged', () => {
    const review = row('Socket', 'spoken', 5200, null, 'review');
    expect(review).toContain('Review');
    expect(review).toContain('you said');
    const quiet = row('Old line', null, 1500, null);
    expect(quiet).not.toContain('typed');
    expect(quiet).not.toContain('needs price');
    expect(quiet).not.toContain('you said');
    expect(quiet).not.toContain('catalog');
    expect(quiet).toContain('$15.00');
  });
});
