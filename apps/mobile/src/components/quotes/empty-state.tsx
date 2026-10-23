import { View, Text, StyleSheet } from 'react-native';
import { quotesEmptyCopy } from '../../quotes/empty-copy';
import { colors, spacing, typography } from '../../theme/tokens';

interface QuotesEmptyStateProps {
  archived?: boolean;
}

/** Quote history empty list. Record a quote and Type a quote sit on the screen. */
export function QuotesEmptyState({ archived = false }: QuotesEmptyStateProps): JSX.Element {
  const { heading, body } = quotesEmptyCopy(archived ? 'archived' : 'active');
  return (
    <View style={styles.container}>
      <Text style={styles.heading}>{heading}</Text>
      <Text style={styles.body}>{body}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    padding: spacing.xl,
  },
  heading: {
    fontSize: typography.heading.fontSize,
    fontWeight: typography.heading.fontWeight,
    lineHeight: typography.heading.lineHeight,
    color: colors.text,
    textAlign: 'center',
    marginBottom: spacing.sm,
  },
  body: {
    fontSize: typography.body.fontSize,
    fontWeight: typography.body.fontWeight,
    lineHeight: typography.body.lineHeight,
    color: colors.mutedText,
    textAlign: 'center',
  },
});
