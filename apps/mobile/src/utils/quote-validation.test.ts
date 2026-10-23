import { canSend } from './quote-validation';

describe('canSend', () => {
  it('returns false when there are no items', () => {
    expect(canSend(0)).toBe(false);
  });

  it('returns true when there is at least one line, with or without a phone', () => {
    expect(canSend(1)).toBe(true);
    expect(canSend(3)).toBe(true);
  });
});
