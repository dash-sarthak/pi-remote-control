import type { FetchLike, GetRandomValues, OpenSocket } from '@pirc/client';
import { createContext, useContext, type ComponentType } from 'react';

import type { PairingStorage } from './pairing-storage';

/** Props of the QR scanner: it calls `onScan` with each decoded code. */
export interface ScannerProps {
  readonly onScan: (text: string) => void;
}

/**
 * Everything the app takes from the device, injected so tests can run the
 * real screens and the real `@pirc/client` with the network, the camera,
 * and secure storage replaced at their boundaries.
 */
export interface AppPlatform {
  readonly openSocket: OpenSocket;
  readonly fetch: FetchLike;
  readonly getRandomValues: GetRandomValues;
  /** Shown on the laptop in `pair --list`. */
  readonly deviceName: string;
  readonly storage: PairingStorage;
  readonly Scanner: ComponentType<ScannerProps>;
  /** Reconnection delays; the client's defaults when omitted. */
  readonly retryDelaysMs?: readonly number[];
}

/** The platform the app runs on; provided once by `AppShell`. */
export const PlatformContext = createContext<AppPlatform | null>(null);

/** The current {@link AppPlatform}. */
export function usePlatform(): AppPlatform {
  const platform = useContext(PlatformContext);
  if (platform === null) throw new Error('usePlatform needs an AppShell above it');
  return platform;
}
