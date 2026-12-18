/**
 * `node src/identity-cli.mjs`: prints pi-serve's pin (base64 sha-256 of its
 * public key), creating the identity in ~/.pichat/identity on first use.
 * tools/build-apk.sh builds the pin into the APK, which trusts only the
 * server that proves it holds the matching key.
 */
import { homedir } from 'node:os'
import { identityDir, loadIdentity } from './identity.mjs'

const { pin } = await loadIdentity(identityDir(homedir()))
console.log(pin)
