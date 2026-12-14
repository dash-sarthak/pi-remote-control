/**
 * Which callers pi-serve answers. Any app on the phone can reach
 * 127.0.0.1:7777, so the API and artifacts answer only a paired PiChat
 * app: it holds a random secret in its private storage and sends it on
 * every request (an HttpOnly cookie from the WebView, a bearer header from
 * native code). Pairing takes a one-time code that pi-serve posts as a
 * notification, so only the person holding the phone can complete it.
 * pi-serve keeps sha-256 hashes of paired secrets, never the secrets.
 */
import { createHash, randomBytes, randomInt, timingSafeEqual } from 'node:crypto'
import { readFile, writeFile } from 'node:fs/promises'

/** The cookie the app's WebView carries its secret in. */
export const CLIENT_COOKIE = 'pichat_client'

/** How long a pairing code stays good. */
const CODE_TTL_MS = 5 * 60_000

/**
 * The shortest gap between two codes while one is still waiting, so no caller
 * can flood the notifications; a code burned by a wrong guess can be replaced
 * at once, since every wrong guess counts toward the lock.
 */
const CODE_GAP_MS = 10_000

/** Wrong codes in a row that lock pairing until pi-serve restarts. */
const MAX_FAILURES = 5

/** Paired apps remembered; the oldest is forgotten past this (each reinstall pairs anew). */
const MAX_CLIENTS = 5

/** An app secret: 32 random bytes as hex. */
const SECRET = /^[0-9a-f]{64}$/

/**
 * @typedef {{ ok: true } | { ok: false, reason: 'wait' | 'locked' | 'wrong' | 'expired' | 'no-secret' }} PairOutcome
 * @typedef {{ headers: Record<string, string | string[] | undefined> }} Caller
 */

/**
 * @param {string} secret
 * @returns {Buffer} its sha-256
 */
const hashOf = (secret) => createHash('sha256').update(secret).digest()

/**
 * @returns {string} a uniformly random six-digit code
 */
const randomCode = () => String(randomInt(0, 1_000_000)).padStart(6, '0')

/**
 * @param {string} code six digits
 * @returns {string} the code as the notification shows it, `482 913`
 */
const spaced = (code) => `${code.slice(0, 3)} ${code.slice(3)}`

/**
 * @param {Caller} caller
 * @returns {string | null} the secret the caller presented: bearer header first, then cookie
 */
export const presentedSecret = (caller) => {
  const auth = caller.headers.authorization
  if (typeof auth === 'string' && auth.startsWith('Bearer ')) return auth.slice(7).trim()
  const cookie = caller.headers.cookie
  if (typeof cookie !== 'string') return null
  for (const part of cookie.split(';')) {
    const [name, ...value] = part.trim().split('=')
    if (name === CLIENT_COOKIE) return value.join('=')
  }
  return null
}

/**
 * Whether a browser marked the request as started by another site or by a
 * sealed frame (an opaque origin counts as cross-site). The app's own
 * requests say `same-origin`, a typed url `none`; native clients send no
 * such header. Turns the paired cookie away from anything a page that is
 * not the app starts: a website, a fixture frame, an artifact.
 *
 * @param {{ headers: Record<string, string | string[] | undefined> }} caller
 * @returns {boolean}
 */
export const crossSite = (caller) => {
  const site = caller.headers['sec-fetch-site']
  return site !== undefined && site !== 'same-origin' && site !== 'none'
}

/**
 * The pairing state of pi-serve, loaded from `file` (created on first pairing, 0600).
 *
 * @param {{
 *   file: string,
 *   notify: (text: string, copy?: string) => void,
 *   now?: () => number,
 *   newCode?: () => string,
 *   toolsToken?: string,
 * }} options `notify` posts a phone notification, with `copy` on a Copy button when given; `toolsToken` is the dev
 *   tools' secret (`~/.pichat/identity/tools-token`), trusted without pairing
 */
export const loadPairing = async ({
  file,
  notify,
  now = Date.now,
  newCode = randomCode,
  toolsToken,
}) => {
  /** @type {{ hash: string, paired: string }[]} */
  const clients = await readFile(file, 'utf8')
    .then(
      (text) =>
        /** @type {{ clients: { hash: string, paired: string }[] }} */ (JSON.parse(text)).clients,
    )
    .catch(() => [])
  const trusted = () => [
    ...clients.map((client) => Buffer.from(client.hash, 'hex')),
    ...(toolsToken === undefined ? [] : [hashOf(toolsToken)]),
  ]
  /** @type {{ value: string, expires: number } | null} */
  let code = null
  let lastIssued = -Infinity
  let failures = 0

  return {
    /**
     * @param {Caller} caller
     * @returns {boolean} whether the caller presented a paired secret
     */
    authorized(caller) {
      const secret = presentedSecret(caller)
      if (secret === null || !SECRET.test(secret)) return false
      const hash = hashOf(secret)
      return trusted().some((known) => timingSafeEqual(known, hash))
    },

    /**
     * Post a fresh code as a notification, replacing any earlier one.
     *
     * @returns {PairOutcome}
     */
    requestCode() {
      if (failures >= MAX_FAILURES) return { ok: false, reason: 'locked' }
      if (code !== null && now() - lastIssued < CODE_GAP_MS) return { ok: false, reason: 'wait' }
      lastIssued = now()
      code = { value: newCode(), expires: now() + CODE_TTL_MS }
      notify(
        `${spaced(code.value)} — type it into PiChat to pair it. Didn't open PiChat just now? Don't type this anywhere.`,
        code.value,
      )
      return { ok: true }
    },

    /**
     * Pair `secret` if `attempt` is the current code. Every attempt burns the
     * code; five wrong ones in a row lock pairing until pi-serve restarts.
     *
     * @param {string} secret the app's secret, from its cookie
     * @param {string} attempt the code the person typed
     * @returns {Promise<PairOutcome>}
     */
    async pair(secret, attempt) {
      if (failures >= MAX_FAILURES) return { ok: false, reason: 'locked' }
      if (!SECRET.test(secret)) return { ok: false, reason: 'no-secret' }
      const current = code
      code = null
      if (current === null || now() > current.expires) return { ok: false, reason: 'expired' }
      const match =
        attempt.length === current.value.length &&
        timingSafeEqual(Buffer.from(attempt), Buffer.from(current.value))
      if (!match) {
        failures += 1
        if (failures >= MAX_FAILURES) {
          notify(
            'PiChat pairing is locked after five wrong codes. Run `just restart` in Termux to allow pairing again.',
          )
          return { ok: false, reason: 'locked' }
        }
        return { ok: false, reason: 'wrong' }
      }
      failures = 0
      clients.push({ hash: hashOf(secret).toString('hex'), paired: new Date(now()).toISOString() })
      clients.splice(0, Math.max(0, clients.length - MAX_CLIENTS))
      await writeFile(file, `${JSON.stringify({ clients }, null, 2)}\n`, { mode: 0o600 })
      return { ok: true }
    },
  }
}

/**
 * The dev tools' token in `file`, created (0600) on first use. Tools in
 * Termux send it as a bearer header; it is no secret from Termux itself,
 * which can read pi-serve's files anyway — it keeps other apps out.
 *
 * @param {string} file `~/.pichat/identity/tools-token`
 * @returns {Promise<string>}
 */
export const loadToolsToken = async (file) => {
  const existing = await readFile(file, 'utf8').catch(() => null)
  if (existing !== null && SECRET.test(existing.trim())) return existing.trim()
  const token = randomBytes(32).toString('hex')
  await writeFile(file, `${token}\n`, { mode: 0o600 })
  return token
}
