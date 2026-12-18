/**
 * The chat composer: a message box with a send button. While pi runs, the
 * sender chooses whether the message steers the running turn or queues as
 * a follow-up, and a stop button aborts the run. Values come from theme
 * tokens.
 */
import { useState } from 'react';
import { Pressable, StyleSheet, Text, TextInput, View } from 'react-native';

import { useColors } from '@/theme/use-colors';
import { radius, spacing, type } from '@/theme/tokens';

/** Where a message goes while pi is running. */
export type ComposerMode = 'steer' | 'followUp';

/** Properties of {@link Composer}. */
export interface ComposerProps {
  /** True while pi is running a turn; shows the steer/queue choice and stop. */
  readonly running: boolean;
  /** True when the session can no longer take prompts (stopped or failed). */
  readonly disabled?: boolean;
  /** Called with the trimmed message and, while running, the chosen mode. */
  readonly onSend: (message: string, whileRunning: ComposerMode) => void;
  /** Called when stop is pressed. */
  readonly onAbort: () => void;
}

/** Where a new message goes while pi is already running. */
export function Composer({ running, disabled = false, onSend, onAbort }: ComposerProps) {
  const palette = useColors();
  const [text, setText] = useState('');
  const [mode, setMode] = useState<ComposerMode>('steer');
  const send = () => {
    const message = text.trim();
    if (message.length === 0) return;
    onSend(message, running ? mode : 'followUp');
    setText('');
  };
  return (
    <View style={styles.root}>
      {running ? (
        <View style={styles.modes}>
          <ModeChip
            label="Steer"
            chosen={mode === 'steer'}
            onPress={() => {
              setMode('steer');
            }}
          />
          <ModeChip
            label="Queue"
            chosen={mode === 'followUp'}
            onPress={() => {
              setMode('followUp');
            }}
          />
          <Pressable
            accessibilityLabel="Stop"
            accessibilityRole="button"
            onPress={onAbort}
            style={[styles.chip, { backgroundColor: palette.errorContainer }]}
          >
            <Text style={[type.labelLarge, { color: palette.onErrorContainer }]}>Stop</Text>
          </Pressable>
        </View>
      ) : null}
      <View style={styles.row}>
        <TextInput
          accessibilityLabel="Message"
          editable={!disabled}
          multiline
          onChangeText={setText}
          placeholder={disabled ? 'This session has stopped.' : 'Message'}
          placeholderTextColor={palette.onSurfaceVariant}
          style={[
            styles.input,
            {
              backgroundColor: palette.surfaceVariant,
              borderColor: palette.outline,
              color: palette.onSurface,
            },
          ]}
          value={text}
        />
        <Pressable
          accessibilityLabel="Send"
          accessibilityRole="button"
          disabled={disabled || text.trim().length === 0}
          onPress={send}
          style={[styles.send, { backgroundColor: palette.primary }]}
        >
          <Text style={[type.labelLarge, { color: palette.onPrimary }]}>Send</Text>
        </Pressable>
      </View>
    </View>
  );
}

/** One selectable chip of the steer/queue choice. */
function ModeChip({
  label,
  chosen,
  onPress,
}: {
  readonly label: string;
  readonly chosen: boolean;
  readonly onPress: () => void;
}) {
  const palette = useColors();
  return (
    <Pressable
      accessibilityLabel={label}
      accessibilityRole="button"
      accessibilityState={{ selected: chosen }}
      onPress={onPress}
      style={[
        styles.chip,
        chosen
          ? { backgroundColor: palette.secondaryContainer }
          : { backgroundColor: palette.surfaceVariant },
      ]}
    >
      <Text
        style={[
          type.labelLarge,
          { color: chosen ? palette.onSecondaryContainer : palette.onSurfaceVariant },
        ]}
      >
        {label}
      </Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  chip: {
    borderRadius: radius.full,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.xs,
  },
  input: {
    borderRadius: radius.large,
    borderWidth: StyleSheet.hairlineWidth,
    flex: 1,
    minHeight: spacing.xxl,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
    ...type.bodyLarge,
  },
  modes: {
    flexDirection: 'row',
    gap: spacing.sm,
    paddingBottom: spacing.sm,
  },
  root: { padding: spacing.md, paddingTop: spacing.sm },
  row: { alignItems: 'flex-end', flexDirection: 'row', gap: spacing.sm },
  send: {
    borderRadius: radius.full,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
  },
});
