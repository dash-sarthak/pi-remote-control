import { SessionMirror, type BridgeClient, type TranscriptItem } from '@pirc/client';
import { Stack, useLocalSearchParams } from 'expo-router';
import { useEffect, useMemo, useSyncExternalStore } from 'react';
import { StyleSheet, View } from 'react-native';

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
 * One session, kept in sync by a `SessionMirror`. Slice 2 shows the
 * conversation as plain rows; the chat (markdown, tool cards, composer)
 * arrives in slice 3.
 */
export default function SessionScreen() {
  const { id, title } = useLocalSearchParams<{ id: string; title: string }>();
  const { view } = useConnection();
  const mirror = useSessionMirror(view.phase === 'paired' ? view.client : null, id);

  return (
    <Screen>
      <Stack.Screen options={{ title }} />
      {mirror === null || mirror.status === 'idle' || mirror.status === 'loading' ? (
        <Loading caption="Opening session…" />
      ) : mirror.status === 'failed' ? (
        <Body tone="error">{mirror.error?.message ?? 'The session could not be opened.'}</Body>
      ) : (
        <>
          {mirror.status === 'closed' ? <Body tone="muted">This session has stopped.</Body> : null}
          {mirror.transcript.items.length === 0 ? <Body tone="muted">No messages yet</Body> : null}
          {mirror.transcript.items.map((item) => (
            <Row key={item.key} item={item} />
          ))}
        </>
      )}
    </Screen>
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
  return (
    <View style={styles.reply}>
      {item.blocks.map((block, index) =>
        block.kind === 'text' ? (
          <Body key={index}>{block.text}</Body>
        ) : block.kind === 'tool' ? (
          <Body key={index} tone="muted">{`${block.name} · ${block.status}`}</Body>
        ) : null,
      )}
      {item.errorMessage === undefined ? null : <Body tone="error">{item.errorMessage}</Body>}
    </View>
  );
}

const styles = StyleSheet.create({
  bubble: {
    alignSelf: 'flex-end',
    borderRadius: radius.large,
    maxWidth: '85%',
    padding: spacing.md,
  },
  reply: { gap: spacing.xs },
});
