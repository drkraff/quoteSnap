import { MIN_TOUCH_TARGET, spacing } from '../theme/tokens';

/** Visible label on the Quotes primary control. */
export const QUOTES_RECORD_LABEL = 'Record a quote';

/** Maestro and the signup flow wait on this id. Keep it on the primary button. */
export const QUOTES_RECORD_TEST_ID = 'quotes-record';

/**
 * Thumb target above the tab bar. Taller than the old 52dp mic icon.
 * 64dp still leaves a list on a 360×740 dp phone.
 */
export const QUOTES_RECORD_BUTTON_MIN_HEIGHT_DP = 64;

export const QUOTES_TYPE_LINK_MIN_HEIGHT_DP = MIN_TOUCH_TARGET;
export const QUOTES_DOCK_GAP_DP = spacing.sm;
export const QUOTES_DOCK_SIDE_INSET_DP = spacing.md;

/** Type-a-quote link, gap, then the record button. */
export const QUOTES_DOCK_HEIGHT_DP =
  QUOTES_TYPE_LINK_MIN_HEIGHT_DP + QUOTES_DOCK_GAP_DP + QUOTES_RECORD_BUTTON_MIN_HEIGHT_DP;

/** galaxy-s8-plus e2e profile: 720×1480 px at 320 dpi. */
export const GALAXY_S8_PLUS_WIDTH_DP = 360;
export const GALAXY_S8_PLUS_HEIGHT_DP = 740;

/**
 * Opens the existing recorder and starts the take.
 * No quote id — Record again on a draft stays a separate route.
 */
export function quotesRecordRoute(): '/voice-record?start=1' {
  return '/voice-record?start=1';
}

/**
 * List padding so the last row clears the dock. The dock is absolutely
 * positioned inside the tab scene, which already sits above the tab bar;
 * the extra tab-bar offset matches the dock's `bottom` inset.
 */
export function quotesListPaddingBottomDp(input: {
  bottomInsetDp: number;
  tabBarDp: number;
  dockVisible: boolean;
}): number {
  if (!input.dockVisible) {
    return input.bottomInsetDp + input.tabBarDp + spacing.lg;
  }
  return (
    input.bottomInsetDp +
    input.tabBarDp +
    spacing.sm +
    QUOTES_DOCK_HEIGHT_DP +
    spacing.sm
  );
}

/**
 * The record control stays on screen on a 360×740 dp phone: wide enough for
 * the label, at least a 56dp thumb target, and the list still has room above
 * the dock.
 */
export function quotesRecordDockFits(input: {
  screenWidthDp: number;
  screenHeightDp: number;
  topChromeDp: number;
  tabBarDp: number;
  bottomInsetDp: number;
}): boolean {
  const buttonWidth = input.screenWidthDp - QUOTES_DOCK_SIDE_INSET_DP * 2;
  if (buttonWidth < 200) return false;
  if (QUOTES_RECORD_BUTTON_MIN_HEIGHT_DP < 56) return false;
  const padding = quotesListPaddingBottomDp({
    bottomInsetDp: input.bottomInsetDp,
    tabBarDp: input.tabBarDp,
    dockVisible: true,
  });
  const listHeight = input.screenHeightDp - input.topChromeDp - padding;
  return listHeight >= 240;
}
