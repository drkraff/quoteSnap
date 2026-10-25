import React from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { QuoteRow } from './quote-row';
import type { Quote } from '../../db/models/quote';

jest.mock('../../quotes/duplicate-quote', () => ({
  DUPLICATE_QUOTE_A11Y: 'Duplicate quote',
  DUPLICATE_QUOTE_LABEL: 'Duplicate',
}));

jest.mock('react-native-gesture-handler', () => {
  const ReactLib = require('react');
  const { View } = require('react-native');
  return {
    Swipeable: ({ children }: { children: React.ReactNode }) =>
      ReactLib.createElement(View, null, children),
  };
});

describe('QuoteRow', () => {
  it('opens a queued voice quote so the contractor can leave it and type another', () => {
    const onPress = jest.fn();
    const quote = {
      status: 'ai_processing',
      totalCents: 0,
      customerPhone: null,
      voiceJobId: null,
      createdAt: new Date('2026-10-08T00:00:00.000Z'),
    } as Quote;
    let renderer: ReactTestRenderer;
    act(() => {
      renderer = create(
        <QuoteRow
          quote={quote}
          online={false}
          onPress={onPress}
          swipeAction="archive"
          onSwipeAction={jest.fn()}
          onDuplicate={jest.fn()}
        />,
      );
    });

    const row = renderer!.root.findByProps({
      accessibilityLabel: 'Saved on phone - will sync when online',
    });
    const props = row.props as { disabled?: boolean; onPress: () => void };
    expect(props.disabled).not.toBe(true);
    act(() => {
      props.onPress();
    });
    expect(onPress).toHaveBeenCalledWith(quote);
  });
});
