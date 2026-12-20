import { fireEvent, screen, waitFor } from '@testing-library/react-native';
import { renderRouter } from 'expo-router/testing-library';
import { Pressable, Text } from 'react-native';

import { AppShell } from '@/app-shell';
import IndexScreen from '@/app/index';
import PairScreen from '@/app/pair';
import ProjectScreen from '@/app/project';
import SessionScreen from '@/app/session';
import type { AppPlatform, ScannerProps } from '@/platform/platform';

import { FakeBridge, MemoryPairingStorage } from './support/fake-bridge';

const SECRET = 'ab'.repeat(32);

/** Flattens an RN style (possibly an array with nested arrays) into one object, for assertions. */
function flatStyle(style: unknown): Record<string, unknown> {
  if (Array.isArray(style)) return Object.assign({}, ...style.map(flatStyle));
  return typeof style === 'object' && style !== null ? (style as Record<string, unknown>) : {};
}

let bridge: FakeBridge;
let storage: MemoryPairingStorage;
let scans: string[];

/** Stands in for the camera: each press "scans" the next queued text. */
function FakeScanner({ onScan }: ScannerProps) {
  return (
    <Pressable
      accessibilityRole="button"
      onPress={() => {
        const next = scans.shift();
        if (next !== undefined) onScan(next);
      }}
    >
      <Text>Fake camera</Text>
    </Pressable>
  );
}

function platform(): AppPlatform {
  return {
    openSocket: bridge.openSocket,
    fetch: bridge.fetch,
    getRandomValues: (bytes) => {
      bytes.fill(0xab);
      return bytes;
    },
    deviceName: 'Test phone',
    storage,
    Scanner: FakeScanner,
    retryDelaysMs: [20],
  };
}

async function launch() {
  const shell = platform();
  return renderRouter(
    {
      _layout: () => <AppShell platform={shell} />,
      index: IndexScreen,
      pair: PairScreen,
      project: ProjectScreen,
      session: SessionScreen,
    },
    { initialUrl: '/' },
  );
}

beforeEach(() => {
  bridge = new FakeBridge();
  storage = new MemoryPairingStorage();
  scans = [];
});

describe('Given a phone that has never paired', () => {
  it('when the app opens, then it shows the pairing screen', async () => {
    await launch();
    expect(await screen.findByText('Pair with your laptop')).toBeOnTheScreen();
    expect(screen).toHavePathname('/pair');
  });

  it('when the QR code from `pair` is scanned, then the phone pairs, stores the secret, and lists projects', async () => {
    await launch();
    scans.push(bridge.issueLink());
    await fireEvent.press(await screen.findByText('Fake camera'));

    expect(await screen.findByText('app')).toBeOnTheScreen();
    expect(screen).toHavePathname('/');
    expect(storage.saved).toEqual({ bridgeUrl: bridge.url, secret: SECRET, clientId: 'c1' });
  });

  it('when the link is pasted instead, then pairing works the same way', async () => {
    await launch();
    await fireEvent.changeText(await screen.findByLabelText('Pairing link'), bridge.issueLink());
    await fireEvent.press(screen.getByText('Pair'));
    expect(await screen.findByText('app')).toBeOnTheScreen();
  });

  it.each([
    ['text that is not a pairing link', () => 'hello', "That isn't a pairing code"],
    [
      'a code that was already used',
      () => {
        const link = bridge.issueLink();
        void bridge.fetch(`${bridge.url.replace('ws:', 'http:')}/pair`, {
          method: 'POST',
          body: JSON.stringify({
            code: link.split('code=')[1],
            secret: 'cd'.repeat(32),
            name: 'other',
          }),
        });
        return link;
      },
      'already used or has expired',
    ],
    [
      'a code while the laptop is unreachable',
      () => {
        bridge.reachable = false;
        return bridge.issueLink();
      },
      "Can't reach your laptop",
    ],
  ])(
    'when it is %s, then it explains what to do and stays on the pairing screen',
    async (_case, text, message) => {
      await launch();
      await fireEvent.changeText(await screen.findByLabelText('Pairing link'), text());
      await fireEvent.press(screen.getByText('Pair'));
      expect(await screen.findByText(new RegExp(message))).toBeOnTheScreen();
      expect(screen).toHavePathname('/pair');
      expect(storage.saved).toBeNull();
    },
  );
});

describe('Given a phone paired earlier', () => {
  beforeEach(() => {
    bridge.trust(SECRET);
    storage.saved = { bridgeUrl: bridge.url, secret: SECRET, clientId: 'c1' };
  });

  it('when the app opens, then it goes straight to the projects', async () => {
    await launch();
    expect(await screen.findByText('app')).toBeOnTheScreen();
    expect(screen.queryByText('Pair with your laptop')).not.toBeOnTheScreen();
  });

  it('when a project is opened, then its sessions are listed newest first, with live ones marked', async () => {
    bridge.addSession('Fix login');
    bridge.addSession('Refactor auth', [], true);
    await launch();
    await fireEvent.press(await screen.findByText('app'));

    expect(await screen.findByText('Refactor auth')).toBeOnTheScreen();
    const titles = screen
      .getAllByTestId('session-title')
      .map((node) => node.props.children as string);
    expect(titles).toEqual(['Refactor auth', 'Fix login']);
    expect(screen.getAllByText('Running')).toHaveLength(1);
  });

  it('when "New session" is pressed, then a session starts and opens', async () => {
    await launch();
    await fireEvent.press(await screen.findByText('app'));
    await fireEvent.press(await screen.findByText('New session'));
    expect(await screen.findByText('No messages yet')).toBeOnTheScreen();
    expect(bridge.requests).toContain('create_session');
  });

  it('when a stored session is opened, then it is resumed and its conversation is shown', async () => {
    bridge.addSession('Fix login', [
      { role: 'user', content: 'Why does login fail?', timestamp: 1 },
      {
        role: 'assistant',
        content: [{ type: 'text', text: 'The token expired.' }],
        stopReason: 'stop',
        timestamp: 2,
      },
    ]);
    await launch();
    await fireEvent.press(await screen.findByText('app'));
    await fireEvent.press(await screen.findByText('Fix login'));

    expect(await screen.findByText('Why does login fail?')).toBeOnTheScreen();
    expect(screen.getByText('The token expired.')).toBeOnTheScreen();
    expect(bridge.requests).toContain('resume_session');
  });

  it('when the laptop drops off and comes back, then a banner shows while it is away and the list returns', async () => {
    await launch();
    expect(await screen.findByText('app')).toBeOnTheScreen();
    bridge.goOffline();
    expect(await screen.findByText(/Can't reach your laptop/)).toBeOnTheScreen();
    bridge.goOnline();
    await waitFor(() => {
      expect(screen.queryByText(/Can't reach your laptop/)).not.toBeOnTheScreen();
    });
    expect(screen.getByText('app')).toBeOnTheScreen();
  });

  it('when the laptop revokes the pairing, then the app says so and "Pair again" returns to pairing', async () => {
    await launch();
    expect(await screen.findByText('app')).toBeOnTheScreen();
    bridge.revoke(SECRET);
    expect(
      await screen.findByText('This phone is no longer paired with your laptop.'),
    ).toBeOnTheScreen();

    await fireEvent.press(screen.getByText('Pair again'));
    expect(await screen.findByText('Pair with your laptop')).toBeOnTheScreen();
    expect(storage.saved).toBeNull();
  });
});

describe('Given a live session open in the chat', () => {
  let id: string;

  const assistant = (content: unknown, stopReason = 'stop') => ({
    role: 'assistant',
    content,
    stopReason,
    model: 'scripted-model',
  });
  const update = (assistantMessageEvent: Record<string, unknown>) => ({
    type: 'message_update',
    assistantMessageEvent,
  });

  beforeEach(() => {
    bridge.trust(SECRET);
    storage.saved = { bridgeUrl: bridge.url, secret: SECRET, clientId: 'c1' };
    id = bridge.addSession('Fix login', [], true).id;
  });

  /** Opens the stored session from the project list. */
  async function openSession() {
    await launch();
    await fireEvent.press(await screen.findByText('app'));
    await fireEvent.press(await screen.findByText('Fix login'));
  }

  /** Sends a prompt through the composer and waits for pi to take it. */
  async function sendPrompt(message: string) {
    await fireEvent.changeText(await screen.findByLabelText('Message'), message);
    await fireEvent.press(screen.getByLabelText('Send'));
    await waitFor(() => {
      expect(bridge.commands.some((entry) => entry.command.type === 'prompt')).toBe(true);
    });
  }

  it('when the assistant has replied with markdown, then the text is formatted and code is highlighted', async () => {
    bridge.sessions.get(id)!.messages.push(
      { role: 'user', content: [{ type: 'text', text: 'Pin the versions.' }], timestamp: 1 },
      {
        role: 'assistant',
        content: [
          {
            type: 'text',
            text: 'The **pin** drifted. Use `exact` versions.\n\n```ts\nconst x: number = 1;\n```',
          },
        ],
        stopReason: 'stop',
        timestamp: 2,
      },
    );
    await openSession();

    expect(await screen.findByText('Pin the versions.')).toBeOnTheScreen();
    expect(flatStyle(screen.getByText('pin').props.style)).toMatchObject({
      fontWeight: 'bold',
    });
    expect(screen.getByText('exact')).toBeOnTheScreen();
    expect(screen.getByText('ts')).toBeOnTheScreen();
    expect(screen.getByText('const')).toBeOnTheScreen();
  });

  it('when a prompt is sent while pi is idle, then the run starts and the message shows', async () => {
    await openSession();
    await sendPrompt('Pin the versions');

    expect(await screen.findByText('Pin the versions')).toBeOnTheScreen();
    expect(bridge.commands.filter((entry) => entry.command.type === 'prompt')).toEqual([
      { sessionId: id, command: { type: 'prompt', message: 'Pin the versions' } },
    ]);
  });

  it('when the assistant streams a reply, then the text grows under a cursor and settles without it', async () => {
    await openSession();
    await sendPrompt('Hello');
    bridge.push(id, { type: 'message_start', message: assistant([], 'pending') });
    bridge.push(id, update({ type: 'text_start', contentIndex: 0 }));
    bridge.push(id, update({ type: 'text_delta', contentIndex: 0, delta: 'Hel' }));

    expect(await screen.findByText('Hel')).toBeOnTheScreen();
    expect(screen.getByTestId('streaming-cursor')).toBeOnTheScreen();

    bridge.push(id, update({ type: 'text_delta', contentIndex: 0, delta: 'lo!' }));
    expect(await screen.findByText('Hello!')).toBeOnTheScreen();

    bridge.push(id, {
      type: 'message_end',
      message: assistant([{ type: 'text', text: 'Hello!' }]),
    });
    bridge.push(id, { type: 'agent_settled', aborted: false });
    await waitFor(() => {
      expect(screen.queryByTestId('streaming-cursor')).not.toBeOnTheScreen();
    });
    expect(screen.getByText('Hello!')).toBeOnTheScreen();
  });

  it('when the assistant calls a tool, then a card shows its name, progress and output', async () => {
    await openSession();
    await sendPrompt('List the files');
    bridge.push(id, {
      type: 'message_start',
      message: assistant(
        [{ type: 'toolCall', id: 'c1', name: 'bash', arguments: { command: 'ls' } }],
        'pending',
      ),
    });
    bridge.push(id, { type: 'tool_execution_start', toolCallId: 'c1' });

    expect(await screen.findByText('bash')).toBeOnTheScreen();
    expect(screen.getByText('running')).toBeOnTheScreen();

    bridge.push(id, {
      type: 'tool_execution_end',
      toolCallId: 'c1',
      result: { content: [{ type: 'text', text: 'src' }] },
    });
    expect(await screen.findByText('src')).toBeOnTheScreen();
    expect(screen.getByText('done')).toBeOnTheScreen();
  });

  it('when pi is running, then prompts go as steer or follow-up, and abort stops the run', async () => {
    await openSession();
    await sendPrompt('Start a long task');

    await fireEvent.press(await screen.findByLabelText('Steer'));
    await fireEvent.changeText(await screen.findByLabelText('Message'), 'Stop and look at src');
    await fireEvent.press(screen.getByLabelText('Send'));
    expect(await screen.findByText(/Stop and look at src/)).toBeOnTheScreen();
    expect(bridge.commands.at(-1)?.command).toEqual({
      type: 'prompt',
      message: 'Stop and look at src',
      streamingBehavior: 'steer',
    });

    await fireEvent.press(await screen.findByLabelText('Queue'));
    await fireEvent.changeText(await screen.findByLabelText('Message'), 'Then run tests');
    await fireEvent.press(screen.getByLabelText('Send'));
    expect(await screen.findByText(/Then run tests/)).toBeOnTheScreen();
    expect(bridge.commands.at(-1)?.command).toEqual({
      type: 'prompt',
      message: 'Then run tests',
      streamingBehavior: 'followUp',
    });

    await fireEvent.press(await screen.findByLabelText('Stop'));
    await waitFor(() => {
      expect(screen.queryByLabelText('Stop')).not.toBeOnTheScreen();
    });
    // The mirror re-reads messages after the settle; the last pi command is still the abort.
    const notRefresh = bridge.commands.filter((entry) => entry.command.type !== 'get_messages');
    expect(notRefresh.at(-1)?.command).toEqual({ type: 'abort' });
  });
});
