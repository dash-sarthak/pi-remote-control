import { rmSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

/** Where pi-serve records its pid; tools/pi-serve-pid reads it. */
export const PIDFILE = fileURLToPath(new URL('../build/pi-serve.pid', import.meta.url))

/**
 * Record this process's pid for the restart, stop and boot scripts: a
 * sealed process (src/nodump.mjs) is hidden from other processes' /proc,
 * so pgrep cannot find it, but its pid can still be signalled. The file
 * goes away as the process exits, on SIGTERM and SIGINT too.
 *
 * @param {string} [file]
 */
export const recordPid = (file = PIDFILE) => {
  writeFileSync(file, `${process.pid}\n`, { mode: 0o600 })
  process.once('exit', () => rmSync(file, { force: true }))
  process.once('SIGTERM', () => process.exit(143))
  process.once('SIGINT', () => process.exit(130))
}
