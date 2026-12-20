import type { PairedBridge } from '@pirc/client';
import { isClientSecret } from '@pirc/protocol';
import * as SecureStore from 'expo-secure-store';

/** Where the phone keeps its pairing (bridge URL, secret, client id). */
export interface PairingStorage {
  /** The stored pairing, or `null` when there is none or it is unreadable. */
  load(): Promise<PairedBridge | null>;
  save(pairing: PairedBridge): Promise<void>;
  clear(): Promise<void>;
}

/** Secure-store key of the pairing. */
export const PAIRING_KEY = 'pirc.pairing';

/**
 * Reads a stored pairing, rejecting anything that is not a complete, valid one.
 *
 * @param text - The stored JSON, or `null`.
 */
export function parseStoredPairing(text: string | null): PairedBridge | null {
  if (text === null) return null;
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return null;
  }
  if (typeof value !== 'object' || value === null) return null;
  const { bridgeUrl, secret, clientId } = value as Record<string, unknown>;
  if (typeof bridgeUrl !== 'string' || !bridgeUrl.startsWith('ws://')) return null;
  if (!isClientSecret(secret) || typeof clientId !== 'string') return null;
  return { bridgeUrl, secret, clientId };
}

/** The pairing kept in the phone's secure storage (Android Keystore, iOS Keychain). */
export const secureStorePairingStorage: PairingStorage = {
  load: async () => parseStoredPairing(await SecureStore.getItemAsync(PAIRING_KEY)),
  save: (pairing) => SecureStore.setItemAsync(PAIRING_KEY, JSON.stringify(pairing)),
  clear: () => SecureStore.deleteItemAsync(PAIRING_KEY),
};
