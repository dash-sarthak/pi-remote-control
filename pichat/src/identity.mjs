/**
 * pi-serve's identity: a P-256 key that never leaves ~/.pichat/identity and
 * the self-signed certificate it serves TLS with. The app carries the
 * certificate's pin (built into the APK) and trusts nothing that cannot
 * prove it holds this key. Termux has no openssl CLI, so the certificate is
 * written here with node:crypto and a minimal DER encoder.
 */
import {
  createHash,
  createPrivateKey,
  createPublicKey,
  generateKeyPairSync,
  randomBytes,
  sign,
  X509Certificate,
} from 'node:crypto'
import { chmod, mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

/**
 * @param {string} home the user's home directory
 * @returns {string} where pi-serve keeps its identity: `~/.pichat/identity`
 */
export const identityDir = (home) => join(home, '.pichat', 'identity')

/** How long a certificate stays valid; the pin, not the dates, is what the app checks. */
const VALID_YEARS = 10

/**
 * One DER element: tag, definite length, contents.
 *
 * @param {number} tag
 * @param {...Uint8Array} parts the contents, concatenated
 * @returns {Buffer}
 */
const der = (tag, ...parts) => {
  const body = Buffer.concat(parts)
  const n = body.length
  const length =
    n < 0x80
      ? Buffer.from([n])
      : n < 0x100
        ? Buffer.from([0x81, n])
        : Buffer.from([0x82, n >> 8, n & 0xff])
  return Buffer.concat([Buffer.from([tag]), length, body])
}

/** @param {...Uint8Array} parts @returns {Buffer} */
const sequence = (...parts) => der(0x30, ...parts)

/**
 * @param {string} dotted an object identifier such as `2.5.4.3`
 * @returns {Buffer}
 */
const oid = (dotted) => {
  const [first = 0, second = 0, ...rest] = dotted.split('.').map(Number)
  const bytes = [first * 40 + second]
  for (const arc of rest) {
    const groups = [arc & 0x7f]
    for (let left = arc >>> 7; left > 0; left >>>= 7) groups.unshift((left & 0x7f) | 0x80)
    bytes.push(...groups)
  }
  return der(0x06, Buffer.from(bytes))
}

/**
 * UTCTime before 2050, GeneralizedTime from then on (RFC 5280 4.1.2.5).
 *
 * @param {Date} date
 * @returns {Buffer}
 */
const time = (date) => {
  const iso = date.toISOString().replace(/[-:T]/g, '').slice(0, 14)
  return date.getUTCFullYear() < 2050
    ? der(0x17, Buffer.from(`${iso.slice(2)}Z`))
    : der(0x18, Buffer.from(`${iso}Z`))
}

/**
 * @param {string} id the extension's object identifier
 * @param {boolean} critical
 * @param {Buffer} value the extension's DER value
 * @returns {Buffer}
 */
const extension = (id, critical, value) =>
  sequence(oid(id), ...(critical ? [der(0x01, Buffer.from([0xff]))] : []), der(0x04, value))

const ECDSA_SHA256 = sequence(oid('1.2.840.10045.4.3.2'))
const NAME = sequence(der(0x31, sequence(oid('2.5.4.3'), der(0x0c, Buffer.from('pi-serve')))))

/**
 * A self-signed X.509 v3 certificate for `key`: subject and issuer
 * `CN=pi-serve`, valid ten years from `now`, subjectAltName IP 127.0.0.1
 * and a CA basic constraint so TLS clients accept it as its own trust anchor.
 *
 * @param {import('node:crypto').KeyObject} key a P-256 private key
 * @param {Date} now the start of the validity period
 * @returns {string} the certificate as PEM
 */
export const selfSignedCert = (key, now) => {
  const until = new Date(now)
  until.setUTCFullYear(until.getUTCFullYear() + VALID_YEARS)
  const serial = randomBytes(16)
  serial[0] = (serial[0] ?? 0) & 0x7f
  const spki = createPublicKey(key).export({ type: 'spki', format: 'der' })
  const tbs = sequence(
    der(0xa0, der(0x02, Buffer.from([2]))),
    der(0x02, serial),
    ECDSA_SHA256,
    NAME,
    sequence(time(now), time(until)),
    NAME,
    spki,
    der(
      0xa3,
      sequence(
        extension('2.5.29.19', true, sequence(der(0x01, Buffer.from([0xff])))),
        extension('2.5.29.17', false, sequence(der(0x87, Buffer.from([127, 0, 0, 1])))),
      ),
    ),
  )
  const signature = sign('sha256', tbs, key)
  const cert = sequence(tbs, ECDSA_SHA256, der(0x03, Buffer.from([0]), signature))
  const lines = cert.toString('base64').match(/.{1,64}/g) ?? []
  return `-----BEGIN CERTIFICATE-----\n${lines.join('\n')}\n-----END CERTIFICATE-----\n`
}

/**
 * @param {string} certPem a PEM certificate
 * @returns {string} the base64 sha-256 of its DER SubjectPublicKeyInfo — the
 *   same pin curl's `--pinnedpubkey sha256//` and the app's check use
 */
export const pinOf = (certPem) => {
  const spki = new X509Certificate(certPem).publicKey.export({ type: 'spki', format: 'der' })
  return createHash('sha256').update(spki).digest('base64')
}

/**
 * pi-serve's key and certificate from `dir`, created there on first use:
 * the directory is 0700 and both files 0600.
 *
 * @param {string} dir where the identity lives (`~/.pichat/identity`)
 * @returns {Promise<{ key: string, cert: string, pin: string }>} PEM key and
 *   certificate, and the certificate's pin
 */
export const loadIdentity = async (dir) => {
  const keyFile = join(dir, 'key.pem')
  const certFile = join(dir, 'cert.pem')
  const existing = await Promise.all([readFile(keyFile, 'utf8'), readFile(certFile, 'utf8')]).catch(
    () => null,
  )
  if (existing !== null) {
    const [key, cert] = existing
    return { key, cert, pin: pinOf(cert) }
  }
  await mkdir(dir, { recursive: true, mode: 0o700 })
  await chmod(dir, 0o700)
  const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
  const key = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString()
  const cert = selfSignedCert(createPrivateKey(key), new Date())
  await writeFile(keyFile, key, { mode: 0o600 })
  await writeFile(certFile, cert, { mode: 0o600 })
  return { key, cert, pin: pinOf(cert) }
}
