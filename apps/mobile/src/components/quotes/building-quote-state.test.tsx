import React from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { BuildingQuoteState } from './building-quote-state';
import { BUILDING_QUOTE_BODY } from '../../quotes/building-quote';

describe('BuildingQuoteState', () => {
  it('offers Type a quote while a voice take is still building', () => {
    const onTypeQuote = jest.fn();
    let renderer: ReactTestRenderer;
    act(() => {
      renderer = create(React.createElement(BuildingQuoteState, { onTypeQuote } as never));
    });

    const tree = JSON.stringify(renderer!.toJSON());
    expect(tree).toContain('Type a quote');
    expect(tree).toContain(BUILDING_QUOTE_BODY);
    const button = renderer!.root.findByProps({ accessibilityLabel: 'Type a quote' });
    expect(button.props.accessibilityState?.disabled).not.toBe(true);
    act(() => {
      button.props.onPress();
    });
    expect(onTypeQuote).toHaveBeenCalledTimes(1);
  });
});
