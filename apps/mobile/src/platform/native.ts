import type { FetchLike, OpenSocket, WebSocketLike } from '@pirc/client';
import * as Crypto from 'expo-crypto';
import * as Device from 'expo-device';

import { QrScanner } from '@/components/qr-scanner';

import { secureStorePairingStorage } from './pairing-storage';
import type { AppPlatform } from './platform';

/**
 * React Native's WebSocket constructor, which takes upgrade headers as a
 * third argument. The DOM typings in Expo's tsconfig only know two.
 */
const NativeWebSocket = WebSocket as unknown as new (
  url: string,
  protocols: undefined,
  options: { headers: Record<string, string> },
) => WebSocketLike;

const openSocket: OpenSocket = (url, headers) =>
  new NativeWebSocket(url, undefined, { headers: { ...headers } });

const fetchLike: FetchLike = (url, init) => fetch(url, init);

/** The real phone: React Native networking, expo-crypto, the camera, and secure storage. */
export const nativePlatform: AppPlatform = {
  openSocket,
  fetch: fetchLike,
  getRandomValues: (bytes) => Crypto.getRandomValues(bytes),
  deviceName: Device.deviceName ?? Device.modelName ?? 'Phone',
  storage: secureStorePairingStorage,
  Scanner: QrScanner,
};
