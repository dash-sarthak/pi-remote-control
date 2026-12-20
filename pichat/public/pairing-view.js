import { pairStatus, requestPairCode, submitPairCode } from './api.js'
import { NEW_CODE_SENT, PAIR_DIGITS, digitsOf, pairNote, sendsNewCode } from './pairing.js'
import { el, logo } from './render.js'

/**
 * Show the pairing screen in `root` until pi-serve trusts this app, then
 * empty `root`. Resolves at once when the app is already paired, or when
 * pi-serve cannot say (the app's own boot then reports what is wrong).
 *
 * The six boxes mirror one transparent numeric input laid over them, so a
 * tap on the boxes focuses a real field and raises the keyboard; the sixth
 * digit sends the code.
 *
 * @param {HTMLElement} root the app's mount point
 * @returns {Promise<void>}
 */
export const pairIfNeeded = async (root) => {
  if (await pairStatus().catch(() => true)) return
  const note = el('p', 'pair-note', pairNote(null).text)
  const problem = el('p', 'pair-note error', '')
  problem.hidden = true
  const boxes = Array.from({ length: PAIR_DIGITS }, () => el('div', 'pair-digit surface', ''))
  const input = /** @type {HTMLInputElement} */ (document.createElement('input'))
  input.className = 'pair-input'
  input.inputMode = 'numeric'
  input.autocomplete = 'one-time-code'
  input.setAttribute('aria-label', 'Pairing code')
  const resend = /** @type {HTMLButtonElement} */ (el('button', 'pair-resend', 'Send a new code'))
  resend.type = 'button'
  root.replaceChildren(
    el('header', 'app-header', el('div', 'heading', el('h1', 'title', 'PiChat'))),
    el(
      'main',
      'home',
      el(
        'div',
        'home-center',
        logo(),
        el('div', 'greeting', 'Pair this app'),
        note,
        el('div', 'pair-digits', ...boxes, input),
        problem,
        resend,
      ),
    ),
  )

  const paint = () => {
    const digits = input.value
    const focused = document.activeElement === input
    boxes.forEach((box, i) => {
      box.textContent = digits[i] ?? ''
      box.classList.toggle('at', focused && i === digits.length)
    })
  }
  /**
   * The line under the boxes: why the last step failed, or a confirmation.
   *
   * @param {import('./pairing.js').PairRefusal | null} refusal
   * @param {string} [confirmation] shown, not as an error, when nothing failed
   */
  const tell = (refusal, confirmation = '') => {
    const text = refusal === null ? confirmation : pairNote(refusal).text
    problem.hidden = text === ''
    problem.textContent = text
    problem.classList.toggle('error', refusal !== null)
  }

  await new Promise((resolvePaired) => {
    input.addEventListener('focus', paint)
    input.addEventListener('blur', paint)
    input.addEventListener('input', async () => {
      input.value = digitsOf(input.value)
      paint()
      if (input.value.length < PAIR_DIGITS) return
      input.disabled = true
      const sent = await submitPairCode(input.value)
      if (sent.ok) {
        resolvePaired(undefined)
        return
      }
      tell(sent.reason)
      input.value = ''
      input.disabled = false
      input.focus()
      paint()
      if (sendsNewCode(sent.reason)) await requestPairCode()
    })
    resend.addEventListener('click', async () => {
      const asked = await requestPairCode()
      tell(asked.ok ? null : asked.reason, NEW_CODE_SENT)
    })
    requestPairCode().then((asked) =>
      tell(asked.ok || asked.reason === 'wait' ? null : asked.reason),
    )
    input.focus()
    paint()
  })
  root.replaceChildren()
}
