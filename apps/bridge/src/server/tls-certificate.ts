import { X509Certificate } from 'node:crypto';
import { readFile, stat } from 'node:fs/promises';
import type { Server as HttpsServer } from 'node:https';
import type { Logger } from '../logging/logger.js';

/** The certificate and key files a TLS bridge serves, as the config names them. */
export interface TlsFiles {
  /** PEM certificate chain, leaf first (Certbot's `fullchain.pem`). */
  readonly certFile: string;
  /** PEM private key of the leaf (Certbot's `privkey.pem`). */
  readonly keyFile: string;
}

/** A certificate and key read from {@link TlsFiles}. */
export interface LoadedTls {
  readonly cert: string;
  readonly key: string;
  /** When the leaf certificate expires, in milliseconds since the epoch. */
  readonly notAfterMs: number;
  /** Identity of both files when read (inode, size, mtime, following symlinks); a change means "read again". */
  readonly stamp: string;
}

/** How often a TLS bridge looks at its certificate files, by default. */
export const DEFAULT_TLS_CHECK_MS = 60_000;

/** Time before expiry from which a TLS bridge warns that its certificate expires soon. */
export const TLS_EXPIRY_WARNING_MS = 48 * 3_600_000;

/** Shortest time between two expiry warnings (or errors) for the same certificate. */
export const TLS_EXPIRY_REPEAT_MS = 6 * 3_600_000;

/**
 * Identity of both files: `stat` follows symlinks, so Certbot pointing
 * `live/…/fullchain.pem` at a new archive file changes it.
 */
async function stampOf(files: TlsFiles): Promise<string> {
  const parts: string[] = [];
  for (const path of [files.certFile, files.keyFile]) {
    const info = await stat(path);
    parts.push(`${String(info.ino)}:${String(info.size)}:${String(info.mtimeMs)}`);
  }
  return parts.join('|');
}

/**
 * Reads the certificate and key files.
 *
 * @throws When either file cannot be read, or the certificate is not PEM X.509.
 */
export async function loadTls(files: TlsFiles): Promise<LoadedTls> {
  const stamp = await stampOf(files);
  const cert = await readFile(files.certFile, 'utf8');
  const key = await readFile(files.keyFile, 'utf8');
  const notAfterMs = Date.parse(new X509Certificate(cert).validTo);
  return { cert, key, notAfterMs, stamp };
}

/** Options for {@link TlsCertificateWatcher}. */
export interface TlsCertificateWatcherOptions {
  readonly server: HttpsServer;
  readonly files: TlsFiles;
  /** What the server was started with. */
  readonly initial: LoadedTls;
  readonly logger: Logger;
  readonly checkMs: number;
  /** Current time in milliseconds since the epoch. */
  readonly clock: () => number;
}

/**
 * Keeps a running HTTPS server on the current certificate, without a restart.
 *
 * Every `checkMs` it compares the files' identity with the last one loaded.
 * When either changed it reads both and installs them with
 * `setSecureContext`; open connections keep the certificate they started
 * with. A pair that cannot be installed (a file mid-write, or a certificate
 * that does not match its key yet, as during Certbot's renewal) is logged as
 * `tls certificate not reloaded` and retried on the next check, while the
 * previous certificate keeps serving.
 *
 * At start and on every check it also logs the expiry: `tls certificate
 * expires soon` (warn) within {@link TLS_EXPIRY_WARNING_MS}, `tls certificate
 * has expired` (error) after it, each at most once per
 * {@link TLS_EXPIRY_REPEAT_MS}, so a renewal that stopped working is seen.
 */
export class TlsCertificateWatcher {
  private current: LoadedTls;
  private lastExpiryNoticeMs: number | undefined;
  private checking = false;
  private readonly timer: NodeJS.Timeout;

  /** Logs the loaded certificate and starts checking. */
  constructor(private readonly options: TlsCertificateWatcherOptions) {
    this.current = options.initial;
    this.logLoaded();
    this.noticeExpiry();
    this.timer = setInterval(() => {
      void this.check();
    }, options.checkMs);
    this.timer.unref();
  }

  /** Stops checking. */
  stop(): void {
    clearInterval(this.timer);
  }

  private async check(): Promise<void> {
    if (this.checking) return;
    this.checking = true;
    try {
      await this.reloadIfChanged();
      this.noticeExpiry();
    } finally {
      this.checking = false;
    }
  }

  private async reloadIfChanged(): Promise<void> {
    const { files, server, logger } = this.options;
    let next: LoadedTls;
    try {
      if ((await stampOf(files)) === this.current.stamp) return;
      next = await loadTls(files);
      server.setSecureContext({ cert: next.cert, key: next.key });
    } catch (error) {
      logger.warn(
        { err: error, certFile: files.certFile, keyFile: files.keyFile },
        'tls certificate not reloaded',
      );
      return;
    }
    this.current = next;
    this.lastExpiryNoticeMs = undefined;
    logger.info(
      { certFile: files.certFile, notAfter: new Date(next.notAfterMs).toISOString() },
      'tls certificate reloaded',
    );
  }

  private logLoaded(): void {
    this.options.logger.info(
      {
        certFile: this.options.files.certFile,
        notAfter: new Date(this.current.notAfterMs).toISOString(),
      },
      'tls certificate loaded',
    );
  }

  private noticeExpiry(): void {
    const now = this.options.clock();
    const left = this.current.notAfterMs - now;
    if (left > TLS_EXPIRY_WARNING_MS) return;
    if (
      this.lastExpiryNoticeMs !== undefined &&
      now - this.lastExpiryNoticeMs < TLS_EXPIRY_REPEAT_MS
    ) {
      return;
    }
    this.lastExpiryNoticeMs = now;
    const fields = {
      certFile: this.options.files.certFile,
      notAfter: new Date(this.current.notAfterMs).toISOString(),
    };
    if (left <= 0) this.options.logger.error(fields, 'tls certificate has expired');
    else
      this.options.logger.warn(
        { ...fields, hoursLeft: Math.floor(left / 3_600_000) },
        'tls certificate expires soon',
      );
  }
}
