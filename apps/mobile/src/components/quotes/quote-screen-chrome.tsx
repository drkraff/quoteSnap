import { useLayoutEffect, useState, type ReactNode } from 'react';
import {
  I18nManager,
  Modal,
  Pressable,
  StyleSheet,
  Text,
  View,
  type StyleProp,
  type ViewStyle,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useNavigation, useRouter } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { SETTINGS_HEADER_LABEL } from '../app/app-header-actions';
import { SEND_FEEDBACK_LABEL } from '../../feedback/copy';
import { useFeedback } from '../../feedback/feedback-context';
import { LOGOUT_HEADER_LABEL } from '../../navigation/app-tabs';
import { useAuthStore } from '../../store/auth-store';
import { colors, spacing } from '../../theme/tokens';
import { QUOTE_TOTAL_LABEL, SUBTOTAL_LABEL } from '../../utils/line-items';
import { StatusBadge } from './status-badge';

/** One bottom row. Share is filled; the other actions are text buttons beside it. */
export const QUOTE_ACTION_ROW_HEIGHT = 64;

export const QUOTE_ACTION_BAR_PADDING_H = spacing.sm;
export const QUOTE_ACTION_BAR_GAP = spacing.xs;

export const QUOTE_ACTION_MIN_WIDTH = {
  primary: 72,
  copyApprovalLink: 105,
  textQuote: 56,
  duplicate: 88,
} as const;

export type QuoteActionSlot = keyof typeof QUOTE_ACTION_MIN_WIDTH;

export const QUOTE_ACTION_FLEX_GROW: Record<QuoteActionSlot, number> = {
  primary: 1.2,
  copyApprovalLink: 1,
  textQuote: 0.85,
  duplicate: 0.9,
};

export type QuoteHandoff = 'idle' | 'file' | 'text';

/** Sent detail minima plus padding and gaps are 349, which fits a 360 dp phone. */
export function quoteActionRowFits(
  windowWidth: number,
  slots: readonly QuoteActionSlot[],
): boolean {
  const gaps = Math.max(slots.length - 1, 0) * QUOTE_ACTION_BAR_GAP;
  const minima = slots.reduce((sum, slot) => sum + QUOTE_ACTION_MIN_WIDTH[slot], 0);
  return windowWidth >= QUOTE_ACTION_BAR_PADDING_H * 2 + gaps + minima;
}

function actionSlotStyle(slot: QuoteActionSlot): ViewStyle {
  return {
    minWidth: QUOTE_ACTION_MIN_WIDTH[slot],
    flexGrow: QUOTE_ACTION_FLEX_GROW[slot],
    flexShrink: 1,
    flexBasis: 0,
  };
}

/** Scroll padding so the last line can sit 16dp above the action row. */
export function quoteScrollPadding(bottomInset: number): number {
  return QUOTE_ACTION_ROW_HEIGHT + bottomInset + 16;
}

type QuoteScreenChromeOptions = {
  title: string;
  /** Empty hides the chip. Sent/Approved/Declined/Expired use the readable status colors. */
  status: string;
  quoteId?: string;
};

/**
 * Shared app bar for the draft and the sent quote.
 * headerTitleAlign "left" is the leading edge: React Navigation applies it with
 * marginStart inside a row that flips in RTL, so a Hebrew locale stays readable.
 */
export function useQuoteScreenChrome({
  title,
  status,
  quoteId,
}: QuoteScreenChromeOptions): ReactNode {
  const navigation = useNavigation();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { open } = useFeedback();
  const logout = useAuthStore((s) => s.logout);
  const [menuOpen, setMenuOpen] = useState(false);

  useLayoutEffect(() => {
    navigation.setOptions({
      headerTitleAlign: 'left',
      headerBackVisible: false,
      tabBarStyle: { display: 'none' },
      headerTitle: () => (
        <View style={styles.titleRow}>
          <Text style={styles.titleText} numberOfLines={1}>
            {title}
          </Text>
          {status ? <StatusBadge status={status} /> : null}
        </View>
      ),
      headerLeft: () => (
        <Pressable
          testID="quote-header-back"
          accessibilityRole="button"
          accessibilityLabel="Back"
          onPress={() => {
            router.back();
          }}
          style={styles.iconButton}
        >
          <Ionicons
            name={I18nManager.isRTL ? 'chevron-forward' : 'chevron-back'}
            size={24}
            color={colors.text}
          />
        </Pressable>
      ),
      headerRight: () => (
        <Pressable
          testID="quote-header-menu"
          accessibilityRole="button"
          accessibilityLabel="More"
          onPress={() => {
            setMenuOpen(true);
          }}
          style={styles.iconButton}
        >
          <Ionicons name="ellipsis-horizontal" size={22} color={colors.text} />
        </Pressable>
      ),
    });
  }, [navigation, router, status, title]);

  function closeMenu(): void {
    setMenuOpen(false);
  }

  return (
    <Modal
      visible={menuOpen}
      transparent
      animationType="fade"
      onRequestClose={closeMenu}
    >
      <View style={styles.menuRoot}>
        <Pressable style={styles.menuBackdrop} onPress={closeMenu} accessibilityLabel="Close menu" />
        <View style={[styles.menu, { marginTop: insets.top + spacing.sm }]}>
          <MenuItem
            label={SEND_FEEDBACK_LABEL}
            onPress={() => {
              closeMenu();
              void open({ quoteId });
            }}
          />
          <MenuItem
            label={SETTINGS_HEADER_LABEL}
            onPress={() => {
              closeMenu();
              router.push('/(app)/settings');
            }}
          />
          <MenuItem
            testID="header-logout"
            label={LOGOUT_HEADER_LABEL}
            onPress={() => {
              closeMenu();
              void logout();
            }}
          />
        </View>
      </View>
    </Modal>
  );
}

function MenuItem({
  label,
  onPress,
  testID,
}: {
  label: string;
  onPress: () => void;
  testID?: string;
}): ReactNode {
  return (
    <Pressable
      testID={testID}
      accessibilityRole="button"
      accessibilityLabel={label}
      onPress={onPress}
      style={({ pressed }) => [styles.menuItem, pressed && styles.menuItemPressed]}
    >
      <Text style={styles.menuLabel}>{label}</Text>
    </Pressable>
  );
}

export function QuoteActionBar({
  bottomInset,
  children,
}: {
  bottomInset: number;
  children: ReactNode;
}): ReactNode {
  return (
    <View
      style={[
        styles.actionBar,
        { height: QUOTE_ACTION_ROW_HEIGHT + bottomInset, paddingBottom: bottomInset },
      ]}
    >
      {children}
    </View>
  );
}

export function FilledAction({
  label,
  onPress,
  disabled,
  testID,
  accessibilityLabel,
  slot = 'primary',
}: {
  label: string;
  onPress: () => void;
  disabled?: boolean;
  testID?: string;
  accessibilityLabel?: string;
  slot?: 'primary';
}): ReactNode {
  return (
    <Pressable
      testID={testID}
      disabled={disabled}
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel ?? label}
      accessibilityState={{ disabled: !!disabled, busy: !!disabled }}
      style={({ pressed }) => [
        styles.filled,
        actionSlotStyle(slot),
        (disabled || pressed) && styles.pressed,
      ]}
    >
      <Text style={styles.filledLabel} numberOfLines={2}>
        {label}
      </Text>
    </Pressable>
  );
}

export function TextAction({
  label,
  onPress,
  disabled,
  testID,
  accessibilityLabel,
  accessibilityHint,
  slot,
}: {
  label: string;
  onPress: () => void;
  disabled?: boolean;
  testID?: string;
  accessibilityLabel?: string;
  accessibilityHint?: string;
  slot: Exclude<QuoteActionSlot, 'primary'>;
}): ReactNode {
  return (
    <Pressable
      testID={testID}
      disabled={disabled}
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel ?? label}
      accessibilityHint={accessibilityHint}
      accessibilityState={{ disabled: !!disabled }}
      style={({ pressed }) => [
        styles.textAction,
        actionSlotStyle(slot),
        disabled && styles.textActionDisabled,
        pressed && !disabled && styles.pressed,
      ]}
    >
      <Text style={styles.textActionLabel} numberOfLines={2}>
        {label}
      </Text>
    </Pressable>
  );
}

export function QuoteTotalsBlock({
  subtotal,
  taxLabel,
  taxAmount,
  total,
  subtotalLabel = SUBTOTAL_LABEL,
  totalLabel = QUOTE_TOTAL_LABEL,
}: {
  subtotal: string;
  taxLabel: string | null;
  taxAmount: string | null;
  total: string;
  subtotalLabel?: string;
  totalLabel?: string;
}): ReactNode {
  return (
    <View testID="quote-totals" style={styles.totals}>
      <View style={styles.totalRow}>
        <Text style={styles.mutedLabel}>{subtotalLabel}</Text>
        <Text style={styles.mutedAmount}>{subtotal}</Text>
      </View>
      {taxLabel != null && taxAmount != null ? (
        <View style={styles.totalRow}>
          <Text style={styles.mutedLabel}>{taxLabel}</Text>
          <Text style={styles.mutedAmount}>{taxAmount}</Text>
        </View>
      ) : null}
      <View style={styles.divider} />
      <View style={styles.totalRow}>
        <Text style={styles.totalLabel}>{totalLabel}</Text>
        <Text style={styles.totalAmount}>{total}</Text>
      </View>
    </View>
  );
}

/** Shared line row: description on the leading side, amount on the trailing side. */
export function QuoteLineLayout({
  testID,
  leading,
  trailing,
  style,
  accessibilityLabel,
}: {
  testID?: string;
  leading: ReactNode;
  trailing: ReactNode;
  style?: StyleProp<ViewStyle>;
  accessibilityLabel?: string;
}): ReactNode {
  return (
    <View testID={testID} accessibilityLabel={accessibilityLabel} style={[styles.line, style]}>
      <View style={styles.lineLeading}>{leading}</View>
      <View style={styles.lineTrailing}>{trailing}</View>
    </View>
  );
}

const styles = StyleSheet.create({
  titleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    flexShrink: 1,
  },
  titleText: {
    flexShrink: 1,
    color: colors.text,
    fontSize: 16,
    fontWeight: '700',
  },
  iconButton: {
    width: 48,
    height: 48,
    alignItems: 'center',
    justifyContent: 'center',
  },
  menuRoot: {
    flex: 1,
  },
  menuBackdrop: {
    ...StyleSheet.absoluteFillObject,
    backgroundColor: 'rgba(0,0,0,0.4)',
  },
  menu: {
    alignSelf: 'flex-end',
    marginEnd: spacing.sm,
    minWidth: 220,
    backgroundColor: colors.secondary,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: colors.border,
    overflow: 'hidden',
  },
  menuItem: {
    minHeight: 48,
    justifyContent: 'center',
    paddingHorizontal: spacing.md,
  },
  menuItemPressed: {
    backgroundColor: colors.dominant,
  },
  menuLabel: {
    color: colors.text,
    fontSize: 16,
    fontWeight: '600',
  },
  actionBar: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    paddingHorizontal: QUOTE_ACTION_BAR_PADDING_H,
    flexDirection: 'row',
    alignItems: 'center',
    flexWrap: 'nowrap',
    gap: QUOTE_ACTION_BAR_GAP,
    borderTopWidth: 1,
    borderTopColor: colors.border,
    backgroundColor: colors.dominant,
  },
  filled: {
    height: 48,
    borderRadius: 24,
    backgroundColor: colors.accent,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: spacing.sm,
  },
  filledLabel: {
    color: colors.text,
    fontSize: 15,
    fontWeight: '700',
  },
  textAction: {
    height: 48,
    paddingHorizontal: spacing.xs,
    alignItems: 'center',
    justifyContent: 'center',
  },
  textActionDisabled: {
    opacity: 0.4,
  },
  textActionLabel: {
    color: colors.text,
    fontSize: 14,
    fontWeight: '700',
    textAlign: 'center',
  },
  pressed: {
    opacity: 0.75,
  },
  totals: {
    paddingHorizontal: spacing.md,
    paddingTop: spacing.md,
    paddingBottom: spacing.sm,
    gap: spacing.xs,
  },
  totalRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    minHeight: 28,
    gap: spacing.md,
  },
  mutedLabel: {
    flex: 1,
    fontSize: 16,
    lineHeight: 22,
    color: colors.mutedText,
  },
  mutedAmount: {
    fontSize: 16,
    lineHeight: 22,
    color: colors.mutedText,
    fontVariant: ['tabular-nums'],
  },
  divider: {
    height: 1,
    backgroundColor: colors.border,
    marginVertical: spacing.xs,
  },
  totalLabel: {
    flex: 1,
    fontSize: 20,
    lineHeight: 26,
    fontWeight: '700',
    color: colors.text,
  },
  totalAmount: {
    fontSize: 20,
    lineHeight: 26,
    fontWeight: '700',
    color: colors.text,
    fontVariant: ['tabular-nums'],
  },
  line: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: spacing.md,
    paddingVertical: 12,
    minHeight: 48,
    borderBottomWidth: 1,
    borderBottomColor: colors.border,
    gap: spacing.sm,
  },
  lineLeading: {
    flex: 1,
  },
  lineTrailing: {
    alignItems: 'flex-end',
    flexShrink: 0,
  },
});
