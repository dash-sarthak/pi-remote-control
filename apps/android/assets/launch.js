/**
 * What a boot brings back, by how the app was launched (owner decision
 * 2026-12-19):
 *
 * - `resumed`: Android stopped the app while it was in the background and
 *   recreated it when the person switched back. That is still switching,
 *   so the app comes back as it was left: the open chat (or New Chat) and
 *   the composer's draft.
 * - `fresh`: the person opened the app after closing it (swiped it away,
 *   or it was never running). The app starts on New Chat, empty.
 *
 * Switching away and back while the app is still running reloads nothing,
 * so the page is simply as it was. The Java shell says which launch this
 * is (`shellBridge.launchKind()`): `resumed` exactly when Android handed
 * the activity its saved instance state.
 *
 * @param {string | undefined} kind `resumed` or `fresh`; anything else counts as fresh
 * @param {{ chat: string | null, draft: string }} saved what the page last left behind
 * @returns {{ chat: string | null, draft: string }} the chat to reopen (null: New Chat) and the draft to put back
 */
export const launchPlan = (kind, saved) =>
  kind === 'resumed' ? { chat: saved.chat, draft: saved.draft } : { chat: null, draft: '' }
