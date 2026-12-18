import type { SessionSummary } from '@pirc/protocol';
import { Stack, useLocalSearchParams, useRouter } from 'expo-router';
import { useState } from 'react';

import { Body, Button, ListRow, Loading, Screen } from '@/components/ui';
import { useConnection, useWhenOpen } from '@/state/connection';

/** When a session last changed, for its list row. */
function describeModified(modified: number): string {
  return new Date(modified).toLocaleString();
}

/** One project's sessions, newest first, and "New session". */
export default function ProjectScreen() {
  const { cwd, name } = useLocalSearchParams<{ cwd: string; name: string }>();
  const { view } = useConnection();
  const router = useRouter();
  const [creating, setCreating] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const { data, error } = useWhenOpen((client) => client.request({ type: 'list_sessions', cwd }));

  const open = (session: SessionSummary) => {
    router.push({ pathname: '/session', params: { id: session.id, title: session.title } });
  };

  const create = async () => {
    if (view.phase !== 'paired') return;
    setCreating(true);
    setFailure(null);
    try {
      const { session } = await view.client.request({ type: 'create_session', cwd });
      open(session);
    } catch (problem) {
      setFailure((problem as Error).message);
    } finally {
      setCreating(false);
    }
  };

  return (
    <Screen>
      <Stack.Screen options={{ title: name }} />
      <Button
        label={creating ? 'Starting…' : 'New session'}
        disabled={creating || view.phase !== 'paired' || view.state.status !== 'open'}
        onPress={() => {
          void create();
        }}
      />
      {failure === null ? null : <Body tone="error">{failure}</Body>}
      {error === undefined ? null : <Body tone="error">{error.message}</Body>}
      {data === undefined ? (
        <Loading caption="Loading sessions…" />
      ) : data.sessions.length === 0 ? (
        <Body tone="muted">No sessions yet.</Body>
      ) : (
        data.sessions.map((session) => (
          <ListRow
            key={session.id}
            title={session.title}
            titleTestID="session-title"
            subtitle={describeModified(session.modified)}
            {...(session.live ? { badge: 'Running' } : {})}
            onPress={() => {
              open(session);
            }}
          />
        ))
      )}
    </Screen>
  );
}
