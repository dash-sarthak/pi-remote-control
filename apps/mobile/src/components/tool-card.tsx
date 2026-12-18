/**
 * One tool call of an assistant reply as a card: the tool's name, where the
 * call is (queued, running, done, failed), the arguments once known, and
 * the output as it arrives. Values come from theme tokens.
 */
import { StyleSheet, Text, View } from 'react-native';

import type { AssistantBlock, ToolStatus } from '@pirc/client';

import { useColors } from '@/theme/use-colors';
import { radius, spacing, type } from '@/theme/tokens';

/** Properties of {@link ToolCard}. */
export interface ToolCardProps {
  /** The tool block to show. */
  readonly block: Extract<AssistantBlock, { kind: 'tool' }>;
}

const STATUS_LABEL: Record<ToolStatus, string> = {
  pending: 'queued',
  running: 'running',
  done: 'done',
  error: 'failed',
};

/** The arguments worth showing on one line, else the whole argument object. */
function argsSummary(args: Readonly<Record<string, unknown>> | undefined): string {
  if (args === undefined) return '';
  const interesting =
    typeof args.command === 'string'
      ? args.command
      : [args.path, args.file_path, args.url].find(
          (value): value is string => typeof value === 'string',
        );
  return interesting ?? JSON.stringify(args);
}

/** One tool call, with its progress and result. */
export function ToolCard({ block }: ToolCardProps) {
  const palette = useColors();
  const statusColour =
    block.status === 'error'
      ? palette.error
      : block.status === 'running' || block.status === 'pending'
        ? palette.primary
        : palette.onSurfaceVariant;
  const summary = argsSummary(block.args);
  return (
    <View testID="tool-card" style={[styles.card, { backgroundColor: palette.surfaceVariant }]}>
      <View style={styles.header}>
        <Text style={[type.labelLarge, { color: palette.onSurface }]}>{block.name}</Text>
        <Text style={[type.labelMedium, { color: statusColour }]}>
          {STATUS_LABEL[block.status]}
        </Text>
      </View>
      {summary.length > 0 ? (
        <Text
          numberOfLines={2}
          style={[styles.mono, type.labelMedium, { color: palette.onSurfaceVariant }]}
        >
          {summary}
        </Text>
      ) : null}
      {block.output.length > 0 ? (
        <Text
          testID="tool-output"
          numberOfLines={12}
          style={[styles.mono, type.bodyMedium, { color: palette.onSurface }]}
        >
          {block.output}
        </Text>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    borderRadius: radius.medium,
    gap: spacing.xs,
    padding: spacing.sm,
  },
  header: {
    alignItems: 'center',
    flexDirection: 'row',
    gap: spacing.sm,
    justifyContent: 'space-between',
  },
  mono: { fontFamily: 'monospace' },
});
