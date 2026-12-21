/**
 * TLS for tests: two committed self-signed certificates for `127.0.0.1`, and
 * clients that trust one of them explicitly (Node's built-in `fetch` and
 * `WebSocket` cannot be given a CA, so these use `node:https`, `node:tls`
 * and the `ws` package).
 *
 * The certificates are test-only, valid until 2126, and were made with:
 *
 * ```sh
 * openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:P-256 -nodes -days 36500 \
 *   -subj "/CN=pirc test <name>" -addext "subjectAltName=IP:127.0.0.1" \
 *   -keyout tls/<name>.key.pem -out tls/<name>.cert.pem
 * ```
 */
import { X509Certificate } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { request } from 'node:https';
import { join } from 'node:path';
import { connect } from 'node:tls';
import { WebSocket } from 'ws';
import { BRIDGE_DIR } from './paths.js';

/** One committed test certificate and its key. */
export interface TestCertificate {
  /** Absolute path of the PEM certificate. */
  readonly certFile: string;
  /** Absolute path of the PEM private key. */
  readonly keyFile: string;
  /** The PEM certificate; also the CA a client must trust, since it is self-signed. */
  readonly cert: string;
  /** The PEM private key. */
  readonly key: string;
  /** SHA-256 fingerprint, as `X509Certificate.fingerprint256` prints it. */
  readonly fingerprint: string;
  /** When the certificate expires, in milliseconds since the epoch. */
  readonly notAfterMs: number;
}

/**
 * Loads one of the two committed test certificates.
 *
 * @param name - `first` or `second`: two different certificates, for replacing one with the other.
 */
export function testCertificate(name: 'first' | 'second'): TestCertificate {
  const dir = join(BRIDGE_DIR, 'test', 'support', 'tls');
  const certFile = join(dir, `${name}.cert.pem`);
  const keyFile = join(dir, `${name}.key.pem`);
  const cert = readFileSync(certFile, 'utf8');
  const parsed = new X509Certificate(cert);
  return {
    certFile,
    keyFile,
    cert,
    key: readFileSync(keyFile, 'utf8'),
    fingerprint: parsed.fingerprint256,
    notAfterMs: Date.parse(parsed.validTo),
  };
}

/** What {@link tlsFetch} resolves with: the parts of a `fetch` response the client reads. */
export interface TlsResponse {
  readonly status: number;
  readonly headers: Readonly<Record<string, string | string[] | undefined>>;
  json(): Promise<unknown>;
}

/**
 * A `fetch` stand-in over `node:https` that trusts `ca`, shaped like the
 * client's `FetchLike`.
 *
 * @param ca - PEM certificate to trust.
 */
export function tlsFetch(ca: string): (
  url: string,
  init?: {
    readonly method?: string;
    readonly headers?: Record<string, string>;
    readonly body?: string;
  },
) => Promise<TlsResponse> {
  return (url, init = {}) =>
    new Promise((resolve, reject) => {
      const outgoing = request(
        url,
        { method: init.method ?? 'GET', headers: init.headers ?? {}, ca },
        (response) => {
          const chunks: Buffer[] = [];
          response.on('data', (chunk: Buffer) => chunks.push(chunk));
          response.on('end', () => {
            const text = Buffer.concat(chunks).toString('utf8');
            resolve({
              status: response.statusCode ?? 0,
              headers: response.headers,
              json: () => Promise.resolve(JSON.parse(text) as unknown),
            });
          });
          response.on('error', reject);
        },
      );
      outgoing.on('error', reject);
      outgoing.end(init.body);
    });
}

/**
 * Opens a `wss://` WebSocket (the `ws` package's client) that trusts `ca`.
 *
 * @param url - `wss://host:port`, optionally with a query.
 * @param headers - Upgrade request headers, for example `authorization`.
 * @param ca - PEM certificate to trust.
 */
export function openTlsWebSocket(
  url: string,
  headers: Readonly<Record<string, string>>,
  ca: string,
): WebSocket {
  return new WebSocket(url, { headers: { ...headers }, ca });
}

/**
 * Opens a TLS connection to `url`'s host and port and reports which
 * certificate the server presented; the handshake must verify against `ca`.
 *
 * @param url - Any `wss://` or `https://` URL of the server.
 * @param ca - PEM certificate to trust.
 * @returns The presented certificate's SHA-256 fingerprint.
 */
export function presentedFingerprint(url: string, ca: string | readonly string[]): Promise<string> {
  const { hostname, port } = new URL(url);
  return new Promise((resolve, reject) => {
    const socket = connect({ host: hostname, port: Number(port), ca: [ca].flat() }, () => {
      const fingerprint = socket.getPeerX509Certificate()?.fingerprint256;
      socket.end();
      if (fingerprint === undefined) reject(new Error('the server presented no certificate'));
      else resolve(fingerprint);
    });
    socket.on('error', reject);
  });
}
