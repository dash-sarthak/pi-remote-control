import { fileURLToPath } from 'node:url'

/** Where `just native` builds the seal addon (native/nodump.c). */
export const NODUMP_ADDON = fileURLToPath(new URL('../build/native/nodump.node', import.meta.url))

/**
 * Make this process non-dumpable: other processes of the same user — the
 * agent's bash, anything else in Termux — can no longer read its memory,
 * environment or maps, so the vault key and decrypted chats it holds stay
 * in it. Verified on the phone: a sealed process even vanishes from a
 * sibling's /proc. Fails closed: the server must not run unsealed.
 *
 * @param {string} [addon] the built addon
 * @throws {Error} when the addon is missing or the kernel refuses
 */
export const sealProcess = (addon = NODUMP_ADDON) => {
  /** @type {{ exports: { seal?: () => boolean } }} */
  const module = { exports: {} }
  try {
    process.dlopen(module, addon)
  } catch (error) {
    throw new Error(`pi-serve cannot seal itself: ${String(error)} (run \`just native\`)`)
  }
  if (module.exports.seal?.() !== true) {
    throw new Error('pi-serve cannot seal itself: still dumpable (run `just native`)')
  }
}
