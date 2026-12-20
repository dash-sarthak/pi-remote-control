import { pairWithBridge } from './pirc/client/index.js'
import { pairNote } from './pair-notes.js'
import { offerLink, onLink, paired, platform, rememberPairing, takeLink } from './platform.js'
import { el, logo } from './render.js'
import { scanView } from './scan-view.js'

/**
 * Show the pairing screen in `root` until this phone is paired with a
 * laptop's bridge, then empty `root`. Resolves at once when it already is.
 *
 * PiChat's screen (its pairing-view.js: the home layout, logo, greeting, a
 * note, a problem line and a text button), paired this project's way: the
 * `pirc://pair` link the laptop's `pair` prints, pasted, scanned from its
 * QR code, or pushed in by the shell's deep link. The phone makes its own
 * secret; `@pirc/client`'s pairWithBridge redeems the link with it.
 *
 * @param {HTMLElement} root the app's mount point
 * @returns {Promise<void>}
 */
export const pairIfNeeded = async (root) => {
  if (paired() !== null) return
  await new Promise((resolvePaired) => show(root, () => resolvePaired(undefined)))
  onLink(null)
  root.replaceChildren()
}

/**
 * Draw the screen and wire it; `done` runs once a pairing is stored.
 *
 * @param {HTMLElement} root
 * @param {() => void} done
 */
const show = (root, done) => {
  const note = el('p', 'pair-note', pairNote(null).text)
  const problem = el('p', 'pair-note', '')
  problem.hidden = true
  const input = /** @type {HTMLInputElement} */ (document.createElement('input'))
  input.className = 'pair-link surface'
  input.type = 'url'
  input.placeholder = 'pirc://pair?…'
  input.autocomplete = 'off'
  input.spellcheck = false
  input.enterKeyHint = 'go'
  input.setAttribute('aria-label', 'Pairing link')
  const scan = /** @type {HTMLButtonElement} */ (el('button', 'pair-resend', 'Scan the QR code'))
  scan.type = 'button'
  root.replaceChildren(
    el('header', 'app-header', el('div', 'heading', el('h1', 'title', 'Pi RC'))),
    el(
      'main',
      'home',
      el(
        'div',
        'home-center',
        logo(),
        el('div', 'greeting', 'Pair with your laptop'),
        note,
        input,
        problem,
        scan,
      ),
    ),
  )

  /**
   * The line under the field: progress, or why the last try failed.
   *
   * @param {string} text empty hides the line
   * @param {boolean} error
   */
  const tell = (text, error) => {
    problem.hidden = text === ''
    problem.textContent = text
    problem.classList.toggle('error', error)
  }

  let busy = false
  /** @param {string} link */
  const pair = async (link) => {
    if (busy) return
    busy = true
    input.value = link
    input.disabled = true
    tell('Pairing…', false)
    try {
      const bridge = await pairWithBridge(link.trim(), {
        name: `Pi RC ${shellBridge.deviceName()}`,
        fetch: platform.fetch,
        getRandomValues: platform.getRandomValues,
      })
      rememberPairing({ secret: bridge.secret, bridgeUrl: bridge.bridgeUrl })
      shellBridge.log('pair redeemed')
      done()
    } catch (error) {
      const failure = /** @type {{ code?: string }} */ (error).code ?? 'unexpected_response'
      shellBridge.log(`pair failed: ${failure}`)
      tell(pairNote(/** @type {import('./pair-notes.js').PairFailure} */ (failure)).text, true)
      input.disabled = false
      busy = false
    }
  }

  shellBridge.log('pair screen shown')
  input.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && input.value.trim() !== '') void pair(input.value)
  })
  input.addEventListener('input', () => {
    if (/^pirc:\/\/pair\?.*code=/.test(input.value.trim())) void pair(input.value)
  })
  scan.addEventListener('click', () => {
    onLink(null)
    scanView(
      root,
      (link) => {
        show(root, done)
        offerLink(link)
      },
      () => show(root, done),
    )
  })

  onLink((link) => void pair(link))
  const pushed = takeLink()
  if (pushed !== null) void pair(pushed)
}
