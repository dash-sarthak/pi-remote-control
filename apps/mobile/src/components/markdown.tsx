/**
 * Assistant text as markdown: formatted text, lists, tables, and fenced
 * code highlighted by Prism (built into `@ronradtke/react-native-markdown-
 * display`). Every colour comes from the theme tokens; while `streaming`,
 * unclosed markdown is sealed mid-stream and a blinking cursor shows.
 */
import { MarkdownStream, type MarkdownStyleMap } from '@ronradtke/react-native-markdown-display';
import { View, useColorScheme, StyleSheet } from 'react-native';

import { useColors } from '@/theme/use-colors';
import { radius, spacing, type } from '@/theme/tokens';

/** Properties of {@link MarkdownBubble}. */
export interface MarkdownBubbleProps {
  /** The markdown source. */
  readonly text: string;
  /** True while the reply is still streaming from pi. */
  readonly streaming?: boolean;
}

/**
 * One markdown block of an assistant reply. The built-in Prism themes
 * (oneLight/oneDark) colour the code tokens; everything else follows the
 * scheme's token palette.
 */
export function MarkdownBubble({ text, streaming = false }: MarkdownBubbleProps) {
  const palette = useColors();
  const scheme = useColorScheme() === 'dark' ? 'dark' : 'light';
  const textColour = { color: palette.onBackground };
  const styles: MarkdownStyleMap = {
    text: textColour,
    textgroup: textColour,
    strong: { fontWeight: 'bold' },
    heading1: { ...type.titleLarge, fontWeight: '500', ...textColour },
    heading2: { ...type.titleMedium, fontWeight: '600', ...textColour },
    heading3: { ...type.bodyLarge, fontWeight: '600', ...textColour },
    heading4: { ...type.bodyMedium, fontWeight: '600', ...textColour },
    heading5: { ...type.bodyMedium, fontWeight: '500', ...textColour },
    heading6: { ...type.bodyMedium, fontWeight: '500', ...textColour },
    link: { color: palette.primary, textDecorationLine: 'underline' },
    blockquote: {
      backgroundColor: palette.surfaceVariant,
      borderColor: palette.outline,
      borderLeftWidth: spacing.xs,
      marginVertical: spacing.xs,
      paddingVertical: spacing.xs,
      paddingHorizontal: spacing.sm,
    },
    code_inline: {
      color: palette.onSurface,
      backgroundColor: palette.surfaceVariant,
      borderWidth: 0,
      paddingHorizontal: spacing.xs,
      borderRadius: radius.small,
    },
    fence: { borderWidth: 0, borderRadius: radius.medium, overflow: 'hidden' },
    fence_header: {
      backgroundColor: palette.surfaceVariant,
      borderBottomWidth: 0,
      paddingHorizontal: spacing.md,
      paddingVertical: spacing.sm,
    },
    fence_language_label: { color: palette.onSurfaceVariant },
    fence_code: { backgroundColor: palette.surfaceVariant, padding: spacing.md },
    bullet_list_icon: { color: palette.onSurfaceVariant },
    ordered_list_icon: { color: palette.onSurfaceVariant },
    hr: { backgroundColor: palette.outline },
    table: { borderColor: palette.outline },
    tr: { borderBottomWidth: StyleSheet.hairlineWidth, borderColor: palette.outline },
    th: { color: palette.onSurface, fontWeight: '600' },
    td: { color: palette.onBackground },
    paragraph: { marginTop: spacing.xs, marginBottom: spacing.xs },
  };
  return (
    <View testID={streaming ? 'streaming-cursor' : undefined}>
      <MarkdownStream
        streaming={streaming}
        cursorColor={palette.primary}
        colorScheme={scheme}
        style={styles}
      >
        {text}
      </MarkdownStream>
    </View>
  );
}
