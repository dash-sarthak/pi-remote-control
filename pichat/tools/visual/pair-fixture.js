/**
 * The pairing screen with pi-serve faked in the page: not paired, a code
 * sent, and the code `482913`. `typed` puts digits in the field the way
 * typing does; `wrong` sends a wrong code so the refusal shows.
 *
 * @param {{ typed: string }} options
 */
export const showPairing = async ({ typed }) => {
  globalThis.fetch = /** @type {typeof fetch} */ (
    async (/** @type {string} */ url, /** @type {RequestInit} */ init) => {
      if (url === '/api/pair' && init?.method !== 'POST') return Response.json({ paired: false })
      if (url === '/api/pair/code') return Response.json({ ok: true })
      const { code } = JSON.parse(String(init?.body))
      return code === '482913'
        ? Response.json({ paired: true })
        : Response.json({ error: 'wrong' }, { status: 403 })
    }
  )
  const { pairIfNeeded } = await import('../../public/pairing-view.js')
  const root = /** @type {HTMLElement} */ (document.querySelector('#app'))
  void pairIfNeeded(root)
  await new Promise((resolveFrame) => requestAnimationFrame(resolveFrame))
  const input = /** @type {HTMLInputElement} */ (root.querySelector('.pair-input'))
  input.focus()
  input.value = typed
  input.dispatchEvent(new Event('input'))
}
