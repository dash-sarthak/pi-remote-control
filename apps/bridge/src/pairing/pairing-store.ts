import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { chmod, mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { PairRequest } from '@pirc/protocol';

/** How long an issued pairing code can be redeemed. */
export const PAIRING_CODE_TTL_MS = 5 * 60_000;

/** Wrong codes in a row after which a store refuses all pairing until the bridge restarts. */
export const MAX_PAIRING_FAILURES = 5;

/** A paired phone (or local tool), as `pair --list` shows it. */
export interface PairedClient {
  /** Short random identifier used by `pair --revoke`. */
  readonly id: string;
  /** Device name the client sent when pairing. */
  readonly name: string;
  /** When it paired, ISO-8601. */
  readonly pairedAt: string;
}

/** A newly issued pairing code. */
export interface IssuedCode {
  /** The code itself; shown once in the pairing link and never stored. */
  readonly code: string;
  /** Expiry, in milliseconds since the Unix epoch. */
  readonly expiresAt: number;
}

/** Outcome of {@link PairingStore.redeem}. */
export type RedeemResult =
  | { readonly ok: true; readonly clientId: string }
  | { readonly ok: false; readonly code: 'invalid_code' | 'pairing_locked' };

/** Options for {@link PairingStore}. */
export interface PairingStoreOptions {
  /** Private directory for `clients.json` and `pairing-codes.json` (created with mode 0700). */
  readonly stateDir: string;
  /** Clock; defaults to `Date.now`. */
  readonly now?: () => number;
}

interface StoredClient extends PairedClient {
  /** sha-256 of the client secret, hex. */
  readonly hash: string;
}

interface StoredCode {
  /** sha-256 of the code, hex. */
  readonly hash: string;
  readonly expiresAt: number;
}

/**
 * The bridge's pairings, kept in files so the `pair` command and a running
 * bridge share them. Only sha-256 hashes of client secrets and codes are
 * written; both files are owner-only (0600). Operations of one store run one
 * at a time. The wrong-code counter lives in memory, so a lock lasts until
 * the bridge process restarts.
 */
export class PairingStore {
  private readonly now: () => number;
  private readonly clientsFile: string;
  private readonly codesFile: string;
  private failures = 0;
  private queue: Promise<unknown> = Promise.resolve();

  /** @param options - State directory and clock. */
  constructor(private readonly options: PairingStoreOptions) {
    this.now = options.now ?? Date.now;
    this.clientsFile = join(options.stateDir, 'clients.json');
    this.codesFile = join(options.stateDir, 'pairing-codes.json');
  }

  /** Issues a one-time code, valid for {@link PAIRING_CODE_TTL_MS}. Expired codes are dropped. */
  issueCode(): Promise<IssuedCode> {
    return this.serialized(async () => {
      const code = randomBytes(18).toString('base64url');
      const expiresAt = this.now() + PAIRING_CODE_TTL_MS;
      const codes = (await this.readCodes()).filter((entry) => entry.expiresAt > this.now());
      codes.push({ hash: sha256(code), expiresAt });
      await this.write(this.codesFile, { codes });
      return { code, expiresAt };
    });
  }

  /**
   * Pairs a client: consumes `request.code` if it is current and records the
   * hash of `request.secret` under a new client id.
   */
  redeem(request: PairRequest): Promise<RedeemResult> {
    return this.serialized(async () => {
      if (this.failures >= MAX_PAIRING_FAILURES) return { ok: false, code: 'pairing_locked' };
      const codes = (await this.readCodes()).filter((entry) => entry.expiresAt > this.now());
      const hash = sha256(request.code);
      const match = codes.find((entry) => hashesEqual(entry.hash, hash));
      if (match === undefined) {
        this.failures += 1;
        return { ok: false, code: 'invalid_code' };
      }
      this.failures = 0;
      await this.write(this.codesFile, { codes: codes.filter((entry) => entry !== match) });
      const client: StoredClient = {
        id: randomBytes(4).toString('hex'),
        name: request.name,
        pairedAt: new Date(this.now()).toISOString(),
        hash: sha256(request.secret),
      };
      await this.write(this.clientsFile, { clients: [...(await this.readClients()), client] });
      return { ok: true, clientId: client.id };
    });
  }

  /**
   * Returns the paired client whose secret is `secret`, or `undefined`.
   *
   * @param secret - The presented bearer secret, or `null` when none was presented.
   */
  async authorize(secret: string | null): Promise<PairedClient | undefined> {
    if (secret === null) return undefined;
    const hash = sha256(secret);
    const found = (await this.readClients()).find((client) => hashesEqual(client.hash, hash));
    return found === undefined ? undefined : publicView(found);
  }

  /** True while `clientId` is paired (it has not been revoked). */
  async isPaired(clientId: string): Promise<boolean> {
    return (await this.readClients()).some((client) => client.id === clientId);
  }

  /** Every paired client, oldest first. */
  async listClients(): Promise<PairedClient[]> {
    return (await this.readClients()).map(publicView);
  }

  /**
   * Forgets a pairing; that client's secret stops working.
   *
   * @returns False when no client has that id.
   */
  revoke(clientId: string): Promise<boolean> {
    return this.serialized(async () => {
      const clients = await this.readClients();
      const kept = clients.filter((client) => client.id !== clientId);
      if (kept.length === clients.length) return false;
      await this.write(this.clientsFile, { clients: kept });
      return true;
    });
  }

  private serialized<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.queue.then(operation);
    this.queue = result.catch(() => undefined);
    return result;
  }

  private async readClients(): Promise<StoredClient[]> {
    const data = await readJson(this.clientsFile);
    const clients = isObject(data) ? data.clients : undefined;
    return Array.isArray(clients) ? clients.filter(isStoredClient) : [];
  }

  private async readCodes(): Promise<StoredCode[]> {
    const data = await readJson(this.codesFile);
    const codes = isObject(data) ? data.codes : undefined;
    return Array.isArray(codes) ? codes.filter(isStoredCode) : [];
  }

  /** Writes `data` as JSON atomically (temp file + rename), owner-only. */
  private async write(path: string, data: unknown): Promise<void> {
    await mkdir(this.options.stateDir, { recursive: true, mode: 0o700 });
    await chmod(this.options.stateDir, 0o700);
    const temporary = `${path}.${randomBytes(4).toString('hex')}.tmp`;
    await writeFile(temporary, `${JSON.stringify(data, null, 2)}\n`, { mode: 0o600 });
    await rename(temporary, path);
  }
}

async function readJson(path: string): Promise<unknown> {
  let text: string;
  try {
    text = await readFile(path, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw error;
  }
  return JSON.parse(text);
}

function sha256(text: string): string {
  return createHash('sha256').update(text).digest('hex');
}

function hashesEqual(a: string, b: string): boolean {
  const left = Buffer.from(a, 'hex');
  const right = Buffer.from(b, 'hex');
  return left.length === right.length && timingSafeEqual(left, right);
}

function publicView(client: StoredClient): PairedClient {
  return { id: client.id, name: client.name, pairedAt: client.pairedAt };
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isStoredClient(value: unknown): value is StoredClient {
  return (
    isObject(value) &&
    typeof value.id === 'string' &&
    typeof value.name === 'string' &&
    typeof value.pairedAt === 'string' &&
    typeof value.hash === 'string'
  );
}

function isStoredCode(value: unknown): value is StoredCode {
  return isObject(value) && typeof value.hash === 'string' && typeof value.expiresAt === 'number';
}
