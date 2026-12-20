import { launchPlan } from './launch.js'
import { DRAFT_KEY, LAST_CHAT_KEY, offerLink } from './platform.js'

/**
 * The Java shell's hooks into the page, kept outside PiChat's modules:
 *
 * - `window.consumePairLink(link)`: a `pirc://pair` deep link goes to the
 *   pairing screen (or waits for it).
 * - `window.consumeNav(value)`: `am start --es open <value>` opens a chat
 *   for scripts, the way a finger does, by clicking its row in PiChat's
 *   drawer once the row is drawn. `<value>` is `newest`, a chat's id, or a
 *   project's folder (its newest chat).
 *
 * The page also restores itself after Android stopped the app in the
 * background (launch.js): the chat it had open (remembered by api.js) and
 * the composer's draft (saved here whenever the page is hidden) come back,
 * unless a pairing link or a navigation request claimed the boot first. An
 * app opened after being closed starts on New Chat and forgets both.
 */

/** How long a navigation request waits for its row to be drawn. */
const NAV_WAIT_MS = 30_000

/**
 * The drawer row a navigation request names, if drawn yet.
 *
 * @param {string} value
 * @returns {HTMLElement | null}
 */
export const rowFor = (value) => {
  const rows = /** @type {HTMLElement[]} */ ([...document.querySelectorAll('.recents [data-id]')])
  if (value === 'newest') return rows[0] ?? null
  return (
    rows.find((row) => row.getAttribute('data-id') === value) ??
    rows.find((row) => row.getAttribute('data-cwd') === value) ??
    null
  )
}

/**
 * Click the named row as soon as it is drawn, or give up after {@link NAV_WAIT_MS}.
 *
 * @param {string} value
 * @param {'nav' | 'restore'} why which outside hand is opening it, as the log's marker
 */
const openChat = (value, why = 'nav') => {
  const found = rowFor(value)
  if (found !== null) {
    shellBridge.log(`${why} open ${found.getAttribute('data-id')}`)
    found.click()
    return
  }
  const watcher = new MutationObserver(() => {
    const row = rowFor(value)
    if (row === null) return
    watcher.disconnect()
    clearTimeout(timer)
    shellBridge.log(`${why} open ${row.getAttribute('data-id')}`)
    row.click()
  })
  const timer = setTimeout(() => {
    watcher.disconnect()
    shellBridge.log(`${why} gave up: ${value}`)
  }, NAV_WAIT_MS)
  watcher.observe(document.body, { childList: true, subtree: true })
}

/**
 * How long the restore waits for a navigation request to claim the boot:
 * Java flushes a held `open` extra right after `linkListenerReady`, a few
 * milliseconds after this module loads; past this, no request is coming.
 */
const RESTORE_AFTER_MS = 500

/** The scheduled restore's timer; zero once cancelled or fired. */
let restoreTimer = 0

const cancelRestore = () => {
  clearTimeout(restoreTimer)
  restoreTimer = 0
}

/** The composer's text field, once PiChat has built it. */
const draftField = () =>
  /** @type {HTMLTextAreaElement | null} */ (document.querySelector('textarea'))

/** Puts a draft back in the composer, as if typed, so PiChat's state sees it. */
const putDraft = (/** @type {string} */ draft) => {
  const field = draftField()
  if (field === null) return
  field.value = draft
  field.dispatchEvent(new Event('input', { bubbles: true }))
}

/**
 * Brings back what {@link launchPlan} says this launch brings back, unless
 * a navigation request took the boot: on a fresh launch, nothing (and the
 * saved chat and draft are forgotten).
 */
const restoreLaunch = () => {
  restoreTimer = 0
  const kind = shellBridge.launchKind()
  shellBridge.log(`launch ${kind}`)
  let plan
  try {
    plan = launchPlan(kind, {
      chat: localStorage.getItem(LAST_CHAT_KEY) || null,
      draft: localStorage.getItem(DRAFT_KEY) ?? '',
    })
    if (plan.chat === null) localStorage.removeItem(LAST_CHAT_KEY)
    if (plan.draft === '') localStorage.removeItem(DRAFT_KEY)
  } catch {
    return // no localStorage (the specs); nothing to restore
  }
  if (plan.draft !== '') putDraft(plan.draft)
  if (plan.chat !== null) openChat(plan.chat, 'restore')
}

/** Saves the draft whenever the page is hidden: Android may stop the app from there. */
const watchDraft = () => {
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'hidden') return
    try {
      localStorage.setItem(DRAFT_KEY, draftField()?.value ?? '')
    } catch {
      // No localStorage (the specs); the draft is just not saved.
    }
  })
}

/**
 * Forgets the remembered chat when the view goes home, so a cold boot lands
 * where the app was: a chat returns to the chat, home returns to home. Opens
 * persist through api.js, not here; this only watches the panes' flip.
 */
const watchView = () => {
  const chat = document.querySelector('main.chat')
  if (chat === null) return
  new MutationObserver(() => {
    if (chat.hidden) {
      try {
        localStorage.removeItem(LAST_CHAT_KEY)
      } catch {
        // No localStorage (the specs); nothing to forget.
      }
    }
  }).observe(chat, { attributes: true, attributeFilter: ['hidden'] })
}

Object.assign(window, {
  consumePairLink: (/** @type {string} */ link) => {
    cancelRestore()
    offerLink(link)
  },
  consumeNav: (/** @type {string} */ value) => {
    cancelRestore()
    openChat(value)
  },
})
shellBridge.linkListenerReady()
restoreTimer = setTimeout(restoreLaunch, RESTORE_AFTER_MS)
watchView()
watchDraft()
