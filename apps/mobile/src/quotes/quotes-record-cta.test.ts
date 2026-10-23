import {
  GALAXY_S8_PLUS_HEIGHT_DP,
  GALAXY_S8_PLUS_WIDTH_DP,
  QUOTES_DOCK_HEIGHT_DP,
  QUOTES_RECORD_BUTTON_MIN_HEIGHT_DP,
  QUOTES_RECORD_LABEL,
  QUOTES_RECORD_TEST_ID,
  quotesListPaddingBottomDp,
  quotesRecordDockFits,
  quotesRecordRoute,
} from './quotes-record-cta';

describe('quotes record button', () => {
  it('opens the existing recorder and starts the take, without a quote id', () => {
    expect(QUOTES_RECORD_LABEL).toBe('Record a quote');
    expect(QUOTES_RECORD_TEST_ID).toBe('quotes-record');
    expect(quotesRecordRoute()).toBe('/voice-record?start=1');
    expect(quotesRecordRoute()).not.toContain('quoteId');
  });

  it('fits a bottom-centred thumb target on the 360×740 dp galaxy-s8-plus profile', () => {
    expect(QUOTES_RECORD_BUTTON_MIN_HEIGHT_DP).toBeGreaterThanOrEqual(56);
    expect(QUOTES_DOCK_HEIGHT_DP).toBe(44 + 8 + 64);
    const padding = quotesListPaddingBottomDp({
      bottomInsetDp: 48,
      tabBarDp: 56,
      dockVisible: true,
    });
    expect(padding).toBe(48 + 56 + 8 + QUOTES_DOCK_HEIGHT_DP + 8);
    expect(
      quotesRecordDockFits({
        screenWidthDp: GALAXY_S8_PLUS_WIDTH_DP,
        screenHeightDp: GALAXY_S8_PLUS_HEIGHT_DP,
        topChromeDp: 80,
        tabBarDp: 56,
        bottomInsetDp: 48,
      }),
    ).toBe(true);
    expect(
      quotesRecordDockFits({
        screenWidthDp: 200,
        screenHeightDp: GALAXY_S8_PLUS_HEIGHT_DP,
        topChromeDp: 80,
        tabBarDp: 56,
        bottomInsetDp: 0,
      }),
    ).toBe(false);
  });

  it('drops the dock padding when the record button is hidden', () => {
    expect(
      quotesListPaddingBottomDp({
        bottomInsetDp: 0,
        tabBarDp: 56,
        dockVisible: false,
      }),
    ).toBe(56 + 24);
  });
});
