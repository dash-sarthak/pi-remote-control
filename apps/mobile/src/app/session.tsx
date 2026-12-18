import { SessionMirror, type BridgeClient, type TranscriptItem } from '@pirc/client';
import { Stack, useLocalSearchParams } from 'expo-router';
import { useEffect, useMemo, useRef, useSyncExternalStore } from 'react';
import { FlatList, KeyboardAvoidingView, Platform, StyleSheet, View } from 'react-native';

import { Composer } from '@/components/composer';
import { MarkdownBubble } from '@/components/markdown';
import { ToolCard } from '@/components/tool-card';
import { Body, Loading, Screen } from '@/components/ui';
import { useConnection } from '@/state/connection';
import { useColors } from '@/theme/use-colors';
import { radius, spacing } from '@/theme/tokens';

/**
 * A `SessionMirror` for the screen's lifetime: built without side effects,
 * started once the connection is open, disposed on unmount. Re-renders on
 * every mirror change through its `version`.
 */
function useSessionMirror(client: BridgeClient | null, sessionId: string): SessionMirror | null {
  const mirror = useMemo(
    () => (client === null ? null : new SessionMirror({ client, sessionId })),
    [client, sessionId],
  );
  useSyncExternalStore(
    (onChange) => (mirror === null ? () => undefined : mirror.onChange(onChange)),
    () => mirror?.version ?? 0,
  );
  useEffect(() => {
    if (mirror === null || client === null) return;
    const begin = () => {
      mirror.start().catch(() => undefined);
    };
    if (client.state.status === 'open') {
      begin();
      return () => {
        mirror.dispose();
      };
    }
    const stop = client.onStateChange((state) => {
      if (state.status !== 'open') return;
      stop();
      begin();
    });
    return () => {
      stop();
      mirror.dispose();
    };
  }, [mirror, client]);
  return mirror;
}

/**
 * One session, kept in sync by a `SessionMirror`: the conversation renders
 * as markdown with tool cards, and the composer sends prompts (steering or
 * queueing them while pi runs) and aborts the run.
 */
export default function SessionScreen() {
  const { id, title } = useLocalSearchParams<{ id: string; title: string }>();
  const { view } = useConnection();
  const palette = useColors();
  const mirror = useSessionMirror(view.phase === 'paired' ? view.client : null, id);
  const list = useRef<FlatList<TranscriptItem>>(null);
  const toEnd = () => list.current?.scrollToEnd({ animated: false });

  if (mirror === null || mirror.status === 'idle' || mirror.status === 'loading') {
    return (
      <Screen>
        <Stack.Screen options={{ title }} />
        <Loading caption="Opening session…" />
      </Screen>
    );
  }
  if (mirror.status === 'failed') {
    return (
      <Screen>
        <Stack.Screen options={{ title }} />
        <Body tone="error">{mirror.error?.message ?? 'The session could not be opened.'}</Body>
      </Screen>
    );
  }

  const rows: TranscriptItem[] = [...mirror.transcript.items];
  for (const [at, text] of mirror.transcript.queue.steering.entries()) {
    rows.push({ kind: 'notice', key: `queue-steer-${at}`, text: `Steered: ${text}` });
  }
  for (const [at, text] of mirror.transcript.queue.followUp.entries()) {
    rows.push({ kind: 'notice', key: `queue-follow-${at}`, text: `Queued: ${text}` });
  }

  return (
    <View style={[styles.fill, { backgroundColor: palette.background }]}>
      <Stack.Screen options={{ title }} />
      <KeyboardAvoidingView
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
        style={styles.fill}
      >
        {mirror.status === 'closed' ? <Body tone="muted">This session has stopped.</Body> : null}
        <FlatList
          ListEmptyComponent={<Body tone="muted">No messages yet</Body>}
          data={rows}
          keyExtractor={(row) => row.key}
          onContentSizeChange={toEnd}
          onLayout={toEnd}
          ref={list}
          renderItem={({ item }) => <Row item={item} />}
          style={styles.fill}
        />
        <Composer
          disabled={mirror.status === 'closed'}
          onAbort={() => {
            mirror.abort().catch(() => undefined);
          }}
          onSend={(message, whileRunning) => {
            mirror.prompt(message, whileRunning).catch(() => undefined);
          }}
          running={mirror.transcript.running}
        />
      </KeyboardAvoidingView>
    </View>
  );
}

function Row({ item }: { readonly item: TranscriptItem }) {
  const palette = useColors();
  if (item.kind === 'user') {
    return (
      <View style={[styles.bubble, { backgroundColor: palette.primaryContainer }]}>
        <Body>{item.text}</Body>
      </View>
    );
  }
  if (item.kind === 'notice') return <Body tone="muted">{item.text}</Body>;
  const lastText = item.blocks.reduce(
    (found, block, at) => (block.kind === 'text' ? at : found),
    -1,
  );
  return (
    <View style={styles.reply}>
      {item.blocks.map((block, index) => {
        switch (block.kind) {
          case 'text':
            return (
              <MarkdownBubble
                key={index}
                streaming={item.streaming && index === lastText}
                text={block.text}
              />
            );
          case 'thinking':
            return (
              <Body key={index} tone="muted">
                {block.text.length > 0 ? block.text : 'Thinking…'}
              </Body>
            );
          case 'tool':
            return <ToolCard key={index} block={block} />;
        }
      })}
      {item.errorMessage === undefined ? null : <Body tone="error">{item.errorMessage}</Body>}
    </View>
  );
}

const styles = StyleSheet.create({
  bubble: {
    alignSelf: 'flex-end',
    borderRadius: radius.large,
    marginVertical: spacing.xs,
    maxWidth: '85%',
    padding: spacing.md,
  },
  fill: { flex: 1 },
  reply: { gap: spacing.xs, marginVertical: spacing.xs },
});
