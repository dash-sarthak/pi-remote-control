import {
  BridgeClient,
  pairWithBridge,
  type ConnectionState,
  type PairedBridge,
} from '@pirc/client';
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';

import { usePlatform } from '@/platform/platform';

/**
 * The app's view of its bridge:
 * `loading` while the stored pairing is read, `unpaired` with none, and
 * `paired` with a live {@link BridgeClient} and its connection state.
 */
export type ConnectionView =
  | { readonly phase: 'loading' }
  | { readonly phase: 'unpaired' }
  | {
      readonly phase: 'paired';
      readonly bridgeUrl: string;
      readonly client: BridgeClient;
      readonly state: ConnectionState;
    };

interface ConnectionContextValue {
  readonly view: ConnectionView;
  /** Pairs with the bridge in a scanned or pasted link and stores the result; throws `PairingError`. */
  readonly pair: (link: string) => Promise<void>;
  /** Forgets the pairing: closes the connection and deletes the stored secret. */
  readonly forget: () => Promise<void>;
}

interface Connected {
  readonly pairing: PairedBridge;
  readonly client: BridgeClient;
}

const ConnectionContext = createContext<ConnectionContextValue | null>(null);

/**
 * Owns the app's single bridge connection. A client is created whenever the
 * pairing changes (read from storage, paired, or forgotten) and closed when
 * it is replaced or the provider unmounts.
 */
export function ConnectionProvider({ children }: { readonly children: ReactNode }) {
  const platform = usePlatform();
  const [connected, setConnected] = useState<Connected | null | undefined>(undefined);
  const [state, setState] = useState<ConnectionState | null>(null);
  const current = useRef<{ readonly client: BridgeClient; readonly stop: () => void } | null>(null);

  const release = useCallback(() => {
    current.current?.stop();
    current.current?.client.close();
    current.current = null;
  }, []);

  const adopt = useCallback(
    (pairing: PairedBridge | null) => {
      release();
      if (pairing === null) {
        setConnected(null);
        setState(null);
        return;
      }
      const client = new BridgeClient({
        url: pairing.bridgeUrl,
        secret: pairing.secret,
        openSocket: platform.openSocket,
        fetch: platform.fetch,
        ...(platform.retryDelaysMs === undefined ? {} : { retryDelaysMs: platform.retryDelaysMs }),
      });
      current.current = { client, stop: client.onStateChange(setState) };
      setConnected({ pairing, client });
      setState(client.state);
    },
    [platform, release],
  );

  useEffect(() => {
    let cancelled = false;
    void platform.storage.load().then((stored) => {
      if (!cancelled) adopt(stored);
    });
    return () => {
      cancelled = true;
      release();
    };
  }, [platform, adopt, release]);

  const pair = useCallback(
    async (link: string) => {
      const paired = await pairWithBridge(link, {
        name: platform.deviceName,
        fetch: platform.fetch,
        getRandomValues: platform.getRandomValues,
      });
      await platform.storage.save(paired);
      adopt(paired);
    },
    [platform, adopt],
  );

  const forget = useCallback(async () => {
    await platform.storage.clear();
    adopt(null);
  }, [platform, adopt]);

  const view: ConnectionView = useMemo(() => {
    if (connected === undefined || (connected !== null && state === null))
      return { phase: 'loading' };
    if (connected === null || state === null) return { phase: 'unpaired' };
    return {
      phase: 'paired',
      bridgeUrl: connected.pairing.bridgeUrl,
      client: connected.client,
      state,
    };
  }, [connected, state]);

  const value = useMemo(() => ({ view, pair, forget }), [view, pair, forget]);
  return <ConnectionContext.Provider value={value}>{children}</ConnectionContext.Provider>;
}

/** The connection view and the pair/forget actions. */
export function useConnection(): ConnectionContextValue {
  const value = useContext(ConnectionContext);
  if (value === null) throw new Error('useConnection needs a ConnectionProvider above it');
  return value;
}

/**
 * Runs `load` with the client whenever the connection (re)opens, and returns
 * its latest result. `reload` runs it again on demand.
 */
export function useWhenOpen<T>(load: (client: BridgeClient) => Promise<T>): {
  readonly data: T | undefined;
  readonly error: Error | undefined;
  readonly reload: () => void;
} {
  const { view } = useConnection();
  const [result, setResult] = useState<{ data?: T; error?: Error }>({});
  const [round, setRound] = useState(0);
  const client = view.phase === 'paired' ? view.client : null;
  const open = view.phase === 'paired' && view.state.status === 'open';
  const latestLoad = useRef(load);
  useEffect(() => {
    latestLoad.current = load;
  });

  useEffect(() => {
    if (client === null || !open) return;
    let cancelled = false;
    latestLoad.current(client).then(
      (data) => {
        if (!cancelled) setResult({ data });
      },
      (error: unknown) => {
        if (!cancelled) setResult((before) => ({ ...before, error: error as Error }));
      },
    );
    return () => {
      cancelled = true;
    };
  }, [client, open, round]);

  const reload = useCallback(() => {
    setRound((value) => value + 1);
  }, []);
  return { data: result.data, error: result.error, reload };
}
