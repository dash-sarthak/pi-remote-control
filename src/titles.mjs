/** System prompt for naming a chat from its first message. */
export const TITLE_PROMPT =
  'Name this chat in 2-6 words, Title Case, no quotes, no trailing period. ' +
  'Reply with the title only.'

/** Longest title kept, in characters. */
const MAX_TITLE = 60

/** Longest first-message excerpt sent for naming, in characters. */
const MAX_SOURCE = 2000

/**
 * A model's title reply as a display title: first line only, without
 * markdown, quotes, a "Title:" label or trailing punctuation, cut at a word
 * boundary past 60 characters.
 *
 * @param {string} raw the model's text reply
 * @returns {string | null} null when nothing usable remains
 */
export const cleanTitle = (raw) => {
  let title = (raw.trim().split('\n')[0] ?? '')
    .replace(/[*_`#]/g, '')
    .replace(/^\s*title\s*:\s*/i, '')
    .replace(/^["'“”‘’\s]+|["'“”‘’\s]+$/g, '')
    .replace(/[.。!]+$/, '')
    .replace(/\s+/g, ' ')
    .trim()
  if (title.length > MAX_TITLE) {
    const cut = title.slice(0, MAX_TITLE + 1)
    title = cut.slice(0, Math.max(cut.lastIndexOf(' '), 1)).trim()
  }
  return title === '' ? null : title
}

/**
 * @param {string} firstMessage the chat's first user message
 * @returns {string} what the namer sees: trimmed, at most 2000 characters
 */
export const titleSource = (firstMessage) => firstMessage.trim().slice(0, MAX_SOURCE)

/**
 * The model that names chats: the first "flash" model among `available`
 * (fast and cheap), else the first available one.
 *
 * @template {{ id: string }} M
 * @param {readonly M[]} available chat models whose provider has credentials
 * @returns {M | undefined}
 */
export const pickTitleModel = (available) =>
  available.find((model) => /flash/i.test(model.id)) ?? available[0]
