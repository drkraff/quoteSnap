import React from 'react';
import { StyleSheet } from 'react-native';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { TEXT_QUOTE_LABEL } from '../../quotes/text-customer-quote';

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
import { COPY_APPROVAL_LINK_LABEL } from '../../quotes/copy-approval-link';
import { DUPLICATE_QUOTE_LABEL } from '../../quotes/duplicate-quote';
import { SHARE_QUOTE_LABEL } from '../../quotes/share-customer-quote';
import type { Quote } from '../../db/models/quote';
import { LineItemRow } from './line-item-row';
import { QuoteDetail } from './quote-detail';
import { QuoteRow } from './quote-row';
import {
  FilledAction,
  QuoteActionBar,
  TextAction,
  quoteActionRowFits,
} from './quote-screen-chrome';

const LONG_LINE_NAME =
  'Run 12/2 Romex from the panel to the new kitchen island receptacle and install a GFCI';

const OFFLINE_LIST_CAPTION = 'Saved on phone - will sync when online';

type HostNode = {
  type?: string;
  props?: { numberOfLines?: number; testID?: string };
  children?: HostChild;
};

type HostChild = string | HostNode | Array<HostChild | string | HostNode> | null;

function lineCaps(tree: unknown, value: string): Array<number | undefined> {
  const caps: Array<number | undefined> = [];
  function walk(node: HostChild): void {
    if (node == null || typeof node === 'string') return;
    if (Array.isArray(node)) {
      node.forEach(walk);
      return;
    }
    const children = node.children;
    const text = Array.isArray(children) ? children : [children];
    if (node.type === 'Text' && text.length === 1 && text[0] === value) {
      caps.push(node.props?.numberOfLines);
    }
    walk(children ?? null);
  }
  walk(tree as HostChild);
  return caps;
}

function showsUncapped(renderer: ReactTestRenderer, value: string): void {
  const caps = lineCaps(renderer.toJSON(), value);
  expect(caps.length).toBeGreaterThan(0);
  for (const cap of caps) {
    expect(cap).toBeUndefined();
  }
}

function allowsLines(renderer: ReactTestRenderer, value: string, linesNeeded: number): void {
  const caps = lineCaps(renderer.toJSON(), value);
  expect(caps.length).toBeGreaterThan(0);
  for (const cap of caps) {
    expect(cap).toBeGreaterThanOrEqual(linesNeeded);
  }
}

function hasStyle(tree: unknown, key: string, value: string): boolean {
  let found = false;
  function walk(node: HostChild): void {
    if (found || node == null || typeof node === 'string') return;
    if (Array.isArray(node)) {
      node.forEach(walk);
      return;
    }
    const style = (node.props as { style?: unknown } | undefined)?.style;
    const flat = StyleSheet.flatten(style as never);
    if (flat?.[key] === value) found = true;
    walk(node.children ?? null);
  }
  walk(tree as HostChild);
  return found;
}

function textForTestId(tree: unknown, testID: string): string | undefined {
  let found: string | undefined;
  function walk(node: HostChild): void {
    if (found != null || node == null || typeof node === 'string') return;
    if (Array.isArray(node)) {
      node.forEach(walk);
      return;
    }
    if (node.props?.testID === testID && Array.isArray(node.children) && typeof node.children[0] === 'string') {
      found = node.children[0];
    }
    walk(node.children ?? null);
  }
  walk(tree as HostChild);
  return found;
}

describe('360dp quote layout', () => {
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

  it('shows a long draft line name and its total', () => {
    let mounted: ReactTestRenderer;
    act(() => {
      mounted = create(
        <LineItemRow
          name={LONG_LINE_NAME}
          quantity={1}
          unit="each"
          unitPriceCents={25500}
          onNameCommit={jest.fn()}
          onQuantityCommit={jest.fn()}
          onUnitPriceCommit={jest.fn()}
          onPriceDetails={jest.fn()}
          onDelete={jest.fn()}
          testID="draft-line-last"
        />,
      );
    });
    showsUncapped(mounted!, LONG_LINE_NAME);
    showsUncapped(mounted!, '$255.00');
    expect(textForTestId(mounted!.toJSON(), 'draft-line-last-total')).toBe('$255.00');
  });

  it('shows a long line name and the quote total on the share screen', () => {
    let mounted: ReactTestRenderer;
    act(() => {
      mounted = create(
        <QuoteDetail
          quote={{
            status: 'sent',
            customerPhone: '5550100',
            totalCents: 25500,
            createdAt: '2026-10-25T00:00:00.000Z',
            sentAt: '2026-10-25T00:00:00.000Z',
            rooms: [],
            photos: [],
          }}
          lineItems={[
            {
              id: 'line-1',
              name: LONG_LINE_NAME,
              quantity: 1,
              unitPriceCents: 25500,
              unit: 'each',
            },
          ]}
        />,
      );
    });
    showsUncapped(mounted!, LONG_LINE_NAME);
    showsUncapped(mounted!, '$255.00');
  });

  it('shows the offline caption on a quotes-list row', () => {
    const quote = {
      status: 'ai_processing',
      totalCents: 0,
      customerPhone: null,
      voiceJobId: null,
      createdAt: new Date('2026-10-25T00:00:00.000Z'),
    } as Quote;
    let mounted: ReactTestRenderer;
    act(() => {
      mounted = create(
        <QuoteRow
          quote={quote}
          online={false}
          onPress={jest.fn()}
          swipeAction="archive"
          onSwipeAction={jest.fn()}
          onDuplicate={jest.fn()}
        />,
      );
    });
    showsUncapped(mounted!, OFFLINE_LIST_CAPTION);
  });

  it('keeps Send, Copy approval link, and Duplicate reachable', () => {
    let mounted: ReactTestRenderer;
    act(() => {
      mounted = create(
        <QuoteActionBar bottomInset={0}>
          <FilledAction slot="primary" label={SHARE_QUOTE_LABEL} onPress={jest.fn()} />
          <TextAction slot="copyApprovalLink" label={COPY_APPROVAL_LINK_LABEL} onPress={jest.fn()} />
          <TextAction slot="textQuote" label={TEXT_QUOTE_LABEL} onPress={jest.fn()} />
          <TextAction slot="duplicate" label={DUPLICATE_QUOTE_LABEL} onPress={jest.fn()} />
        </QuoteActionBar>,
      );
    });
    for (const label of [
      SHARE_QUOTE_LABEL,
      COPY_APPROVAL_LINK_LABEL,
      TEXT_QUOTE_LABEL,
      DUPLICATE_QUOTE_LABEL,
    ]) {
      const button = mounted!.root.findByProps({ accessibilityLabel: label });
      expect(button.props.onPress).toEqual(expect.any(Function));
    }
    allowsLines(mounted!, COPY_APPROVAL_LINK_LABEL, 2);
    allowsLines(mounted!, SHARE_QUOTE_LABEL, 2);
    allowsLines(mounted!, DUPLICATE_QUOTE_LABEL, 1);
    expect(hasStyle(mounted!.toJSON(), 'flexWrap', 'nowrap')).toBe(true);
    const sentDetail = ['primary', 'copyApprovalLink', 'textQuote', 'duplicate'] as const;
    expect(quoteActionRowFits(360, sentDetail)).toBe(true);
    expect(quoteActionRowFits(349, sentDetail)).toBe(true);
    expect(quoteActionRowFits(348, sentDetail)).toBe(false);
    expect(quoteActionRowFits(360, ['primary', 'copyApprovalLink', 'textQuote'])).toBe(true);
    expect(quoteActionRowFits(360, ['primary', 'textQuote', 'duplicate'])).toBe(true);
  });
});
