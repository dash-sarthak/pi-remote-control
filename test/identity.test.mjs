import assert from 'node:assert/strict'
import { createHash, generateKeyPairSync, X509Certificate } from 'node:crypto'
import { mkdtempSync, rmSync, statSync } from 'node:fs'
import { get, createServer } from 'node:https'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, describe, it } from 'node:test'
import { loadIdentity, pinOf, selfSignedCert } from '../src/identity.mjs'

const scratch = mkdtempSync(join(tmpdir(), 'pichat-identity-spec-'))
after(() => rmSync(scratch, { recursive: true, force: true }))

/** @returns {import('node:crypto').KeyObject} a fresh P-256 private key */
const freshKey = () => generateKeyPairSync('ec', { namedCurve: 'prime256v1' }).privateKey

/**
 * Serve one https request with `identity`, fetched by a client that trusts only `ca`.
 *
 * @param {{ key: string, cert: string }} identity
 * @param {string} ca the one certificate the client trusts
 * @returns {Promise<string>} the response body, or the client's error code
 */
const handshake = async (identity, ca) => {
  const server = createServer(identity, (_req, res) => res.end('hello'))
  await new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(undefined)))
  const address = /** @type {import('node:net').AddressInfo} */ (server.address())
  try {
    return await new Promise((resolve) => {
      get({ host: '127.0.0.1', port: address.port, ca }, (res) => {
        let body = ''
        res.on('data', (chunk) => (body += chunk))
        res.on('end', () => resolve(body))
      }).on('error', (error) => resolve(/** @type {NodeJS.ErrnoException} */ (error).code ?? ''))
    })
  } finally {
    server.close()
  }
}

describe('pi-serve identity', () => {
  it('writes a certificate signed by its own key and valid for 127.0.0.1', () => {
    const key = freshKey()
    const cert = new X509Certificate(selfSignedCert(key, new Date('2026-12-13T00:00:00Z')))
    assert.equal(cert.verify(cert.publicKey), true)
    assert.equal(cert.checkIP('127.0.0.1'), '127.0.0.1')
    assert.equal(cert.subject, 'CN=pi-serve')
    assert.equal(cert.validFrom, 'Dec 13 00:00:00 2026 GMT')
    assert.equal(cert.validTo, 'Dec 13 00:00:00 2036 GMT')
  })

  it('completes a TLS handshake with a client that trusts only its certificate', async () => {
    const key = freshKey()
    const cert = selfSignedCert(key, new Date())
    const pem = key.export({ type: 'pkcs8', format: 'pem' }).toString()
    assert.equal(await handshake({ key: pem, cert }, cert), 'hello')
  })

  it('is refused by a client that trusts a different identity', async () => {
    const key = freshKey()
    const cert = selfSignedCert(key, new Date())
    const pem = key.export({ type: 'pkcs8', format: 'pem' }).toString()
    const stranger = selfSignedCert(freshKey(), new Date())
    assert.equal(await handshake({ key: pem, cert }, stranger), 'DEPTH_ZERO_SELF_SIGNED_CERT')
  })

  it('pins the certificate by the sha-256 of its public key, base64', () => {
    const key = freshKey()
    const cert = selfSignedCert(key, new Date())
    const spki = new X509Certificate(cert).publicKey.export({ type: 'spki', format: 'der' })
    assert.equal(pinOf(cert), createHash('sha256').update(spki).digest('base64'))
  })

  it('creates its key and certificate once, readable only by their owner, and reuses them', async () => {
    const dir = join(scratch, 'identity')
    const first = await loadIdentity(dir)
    const second = await loadIdentity(dir)
    assert.equal(second.pin, first.pin)
    assert.equal(second.cert, first.cert)
    assert.equal(statSync(dir).mode & 0o777, 0o700)
    assert.equal(statSync(join(dir, 'key.pem')).mode & 0o777, 0o600)
    assert.equal(statSync(join(dir, 'cert.pem')).mode & 0o777, 0o600)
    assert.equal(first.pin, pinOf(first.cert))
  })
})
