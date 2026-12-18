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
