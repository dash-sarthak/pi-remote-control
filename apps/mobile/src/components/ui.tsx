/**
 * Small building blocks shared by the screens. Every value comes from
 * `theme/tokens.ts` (AGENTS.md); PiChat's look replaces these in slice 4.
 */
import type { ReactNode } from 'react';
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';

import { useColors } from '@/theme/use-colors';
import { radius, spacing, type } from '@/theme/tokens';

/** A full-height screen body with standard padding, scrollable. */
export function Screen({ children }: { readonly children: ReactNode }) {
  const palette = useColors();
  return (
    <ScrollView
      style={{ backgroundColor: palette.background }}
      contentContainerStyle={styles.screen}
      keyboardShouldPersistTaps="handled"
    >
      {children}
    </ScrollView>
  );
}

/** Screen heading. */
export function Title({ children }: { readonly children: ReactNode }) {
  const palette = useColors();
  return <Text style={[type.headlineMedium, { color: palette.onBackground }]}>{children}</Text>;
}

/** Body text; `muted` for secondary information, `error` for problems. */
export function Body({
  children,
  tone = 'normal',
  testID,
}: {
  readonly children: ReactNode;
  readonly tone?: 'normal' | 'muted' | 'error';
  readonly testID?: string;
}) {
  const palette = useColors();
  const color =
    tone === 'error'
      ? palette.error
      : tone === 'muted'
        ? palette.onSurfaceVariant
        : palette.onBackground;
  return (
    <Text testID={testID} style={[type.bodyLarge, { color }]}>
      {children}
    </Text>
  );
}

/** A filled (primary) or tonal button. */
export function Button({
  label,
  onPress,
  disabled = false,
  variant = 'filled',
}: {
  readonly label: string;
  readonly onPress: () => void;
  readonly disabled?: boolean;
  readonly variant?: 'filled' | 'tonal';
}) {
  const palette = useColors();
  const filled = variant === 'filled';
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={onPress}
      style={[
        styles.button,
        {
          backgroundColor: filled ? palette.primary : palette.secondaryContainer,
          opacity: disabled ? 0.5 : 1,
        },
      ]}
    >
      <Text
        style={[
          type.labelLarge,
          { color: filled ? palette.onPrimary : palette.onSecondaryContainer },
        ]}
      >
        {label}
      </Text>
    </Pressable>
  );
}

/** A tappable list row with a title and an optional second line and badge. */
export function ListRow({
  title,
  subtitle,
  badge,
  onPress,
  titleTestID,
}: {
  readonly title: string;
  readonly subtitle?: string;
  readonly badge?: string;
  readonly onPress: () => void;
  readonly titleTestID?: string;
}) {
  const palette = useColors();
  return (
    <Pressable
      accessibilityRole="button"
      onPress={onPress}
      style={[styles.row, { backgroundColor: palette.surfaceVariant }]}
    >
      <View style={styles.rowText}>
        <Text
          testID={titleTestID}
          numberOfLines={1}
          style={[type.titleMedium, { color: palette.onSurface }]}
        >
          {title}
        </Text>
        {subtitle === undefined ? null : (
          <Text numberOfLines={1} style={[type.bodyMedium, { color: palette.onSurfaceVariant }]}>
            {subtitle}
          </Text>
        )}
      </View>
      {badge === undefined ? null : (
        <Text
          style={[
            type.labelMedium,
            styles.badge,
            { color: palette.onPrimaryContainer, backgroundColor: palette.primaryContainer },
          ]}
        >
          {badge}
        </Text>
      )}
    </Pressable>
  );
}

/** A centred spinner with an optional caption. */
export function Loading({ caption }: { readonly caption?: string }) {
  const palette = useColors();
  return (
    <View style={styles.loading}>
      <ActivityIndicator color={palette.primary} />
      {caption === undefined ? null : <Body tone="muted">{caption}</Body>}
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { padding: spacing.md, gap: spacing.md },
  button: {
    alignItems: 'center',
    borderRadius: radius.full,
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.sm + spacing.xs,
  },
  row: {
    alignItems: 'center',
    borderRadius: radius.medium,
    flexDirection: 'row',
    gap: spacing.sm,
    padding: spacing.md,
  },
  rowText: { flex: 1, gap: spacing.xs },
  badge: {
    borderRadius: radius.full,
    overflow: 'hidden',
    paddingHorizontal: spacing.sm,
    paddingVertical: spacing.xs,
  },
  loading: { alignItems: 'center', gap: spacing.sm, padding: spacing.xl },
});
