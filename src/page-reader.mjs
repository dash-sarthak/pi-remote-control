/**
 * Reading one page whole: the chain a fetch goes through when a site
 * answers with its free part, or not at all. Each step is one Bypass
 * Paywalls Clean uses, in the order the extension tries them — ask as the
 * site's rule says, ask as Googlebot, come back with the cookies the site
 * set — and the last step is the one BPC turns to for the sites it cannot
 * fix: a copy one of the public archives saved.
 *
 * @typedef {Object} Reading
 * @property {string} url the address asked for
 * @property {string | null} finalUrl where the site's redirects led
 * @property {number | null} status the last status the site itself answered with
 * @property {'direct' | 'amp' | 'googlebot' | 'agent' | 'cookies' | 'archive.today' | 'wayback' | null} route how the text was read; null when none was
 * @property {'ok' | 'paywalled' | 'blocked' | 'failed'} verdict
 * @property {'html' | 'json' | 'text' | 'pdf' | null} kind
 * @property {string[]} notes what happened on the way, in order
 * @property {string[]} why why the text is only the free part, when it is
 * @property {import('./article.mjs').Article | null} article for an HTML page
 * @property {string} text for any other kind; empty for HTML
 * @property {string | null} saved when read from an archive, when it was saved
 * @property {string | null} failure why nothing was read
 * @property {import('./bpc.mjs').RequestPlan} plan the site's rule
 */

import { randomBytes } from 'node:crypto'
import { mkdir, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

import { extractArticle, MAX_CHARS, paywallScriptIn, subscriptionPrompt } from './article.mjs'
import { BOTS, GOOGLE, GOOGLEBOT_IP, planFor } from './bpc.mjs'
import { BROWSER_HEADERS, get, OWN_AGENT } from './http.mjs'
import { isScanned, markPages, pagesOf } from './pdf.mjs'

/** The whole chain gives up after this long. */
export const BUDGET_MS = 45_000

/** Below this many characters, an article from a page with a wall is its free part. */
const SHORT_ARTICLE = 3_000

/** Below this many characters, an article from a site BPC lists is its free part even without a wall showing. */
const BRIEF_ARTICLE = 600

/** An archive's copy is judged only by its own last lines: the saved page keeps the live site's paywall scripts, which say nothing about the copy. */
const ARCHIVE_MINIMUM = 300

/** A challenge page's title: the interstitials that stand in for a site that refused. */
const CHALLENGE_TITLE =
  /<title[^>]*>[^<]*(just a moment|attention required|security verification|access denied|verifying (you|your|that)|ddos-guard|security check|pardon our interruption|request blocked|bot verification|checking your browser|one (more )?step|prove you (are|'re) (a )?human)/i

/** The scripts those interstitials are built on. Cloudflare's `challenge-platform` is not among them: every page behind Cloudflare carries its script detection, challenge or not. */
const CHALLENGE_MARK = /cf-chl|__cf_chl|cf_chl_opt|datadome|__ddg_|g-recaptcha" data-sitekey/

/** What an interstitial says, where a saved copy of one keeps only its text. */
const CHALLENGE_WORDS =
  /what can i do to prevent this in the future|cloudflare ray id|performance (?:&amp;|&) security by cloudflare|you are being rate limited|please enable cookies|checking if the site connection is secure|verify you are (?:a )?human|px-captcha|perimeterx|incapsula|imperva|access to this page has been denied|request blocked/i

/** Statuses a site gives a request it will not serve. */
const REFUSED = new Set([401, 403, 405, 406, 418, 429, 451, 503])

/**
 * Whether the page is a challenge standing in for the site.
 *
 * @param {string} html
 * @returns {boolean}
 */
const challengeIn = (html) =>
  CHALLENGE_TITLE.test(html) || CHALLENGE_MARK.test(html) || CHALLENGE_WORDS.test(html)

/**
 * Whether a reading is past the paywall: a page shows its free part when
 * its text is short and the page has a wall — one it runs, one it declares,
 * or the invitation to pay it ends with. A whole-length article is whole
 * whatever it ends with: many papers close every article with an appeal.
 *
 * @param {import('./article.mjs').Article} article
 * @param {string} html
 * @param {import('./bpc.mjs').RequestPlan} plan
 * @returns {{ paywalled: boolean, why: string[] }}
 */
export const assess = (article, html, plan) => {
  /** @type {string[]} */
  const why = []
  const short = article.chars < SHORT_ARTICLE
  if (short && subscriptionPrompt(article.body.slice(-600))) {
    why.push('the text ends with a subscription prompt')
  }
  const wall = paywallScriptIn(html)
  const declared = article.free === false
  if (short && (wall || declared)) {
    if (declared) why.push('the page declares the article paid')
    if (wall) why.push('the page runs a paywall')
  } else if (article.chars < BRIEF_ARTICLE && plan.listed) {
    why.push(`only ${article.chars} characters are shown on a site BPC lists`)
  }
  return { paywalled: why.length > 0, why }
}

/**
 * Whether an archive's copy is cut off: it ends asking the reader to pay,
 * or holds almost nothing.
 *
 * @param {import('./article.mjs').Article} article
 * @returns {{ paywalled: boolean, why: string[] }}
 */
export const assessCopy = (article) => {
  /** @type {string[]} */
  const why = []
  if (subscriptionPrompt(article.body.slice(-600)))
    why.push('the copy ends with a subscription prompt')
  if (article.chars < ARCHIVE_MINIMUM) why.push(`the copy holds only ${article.chars} characters`)
  return { paywalled: why.length > 0, why }
}

/**
 * @param {string} setCookies one `Set-Cookie` line
 * @returns {Record<string, string>} its attributes, lower-cased; the name and value are `''` keyed
 */
const cookieParts = (setCookies) => {
  const [pair = '', ...rest] = setCookies.split(';').map((each) => each.trim())
  /** @type {Record<string, string>} */
  const parts = {}
  const at = pair.indexOf('=')
  parts[''] = at === -1 ? pair : pair.slice(0, at)
  parts['value'] = at === -1 ? '' : pair.slice(at + 1)
  for (const attribute of rest) {
    const eq = attribute.indexOf('=')
    parts[eq === -1 ? attribute.toLowerCase() : attribute.slice(0, eq).toLowerCase()] =
      eq === -1 ? '' : attribute.slice(eq + 1)
  }
  return parts
}

/**
 * The cookies a browser would send back to `url` after a response set
 * `setCookies`, less the ones the site's rule drops.
 *
 * @param {string[]} setCookies
 * @param {string} url
 * @param {import('./bpc.mjs').RequestPlan} plan
 * @returns {string} a `Cookie` header's value; empty when there is none
 */
export const cookieHeader = (setCookies, url, plan) => {
  let host = ''
  let path = '/'
  try {
    ;({ hostname: host, pathname: path } = new URL(url))
  } catch {
    return ''
  }
  /** @type {string[]} */
  const kept = []
  for (const line of setCookies) {
    const parts = cookieParts(line)
    const name = parts[''] ?? ''
    if (name === '') continue
    const maxAge = parts['max-age']
    if (maxAge !== undefined && Number(maxAge) <= 0) continue
    const expires = parts['expires']
    if (expires !== undefined && Date.parse(expires) < Date.now()) continue
    const domain = (parts['domain'] ?? '').replace(/^\./, '').toLowerCase()
    if (domain !== '' && host !== domain && !host.endsWith(`.${domain}`)) continue
    if (!path.startsWith(parts['path'] ?? '/')) continue
    const dropped =
      plan.holdCookies === null ? plan.dropCookies.includes(name) : !plan.holdCookies.includes(name)
    if (dropped) continue
    kept.push(`${name}=${parts['value'] ?? ''}`)
  }
  return kept.join('; ')
}

/**
 * The headers for a request under a plan. Asked as Googlebot, the request
 * comes from a Google address, as BPC sends it, unless the rule names
 * another.
 *
 * @param {import('./bpc.mjs').RequestPlan} plan
 * @param {{ userAgent?: string | null, referer?: string | null, cookie?: string }} [changes]
 * @returns {Record<string, string>}
 */
export const headersFor = (plan, changes = {}) => {
  /** @type {Record<string, string>} */
  const headers = { ...BROWSER_HEADERS }
  const userAgent = changes.userAgent === undefined ? plan.userAgent : changes.userAgent
  const referer = changes.referer === undefined ? plan.referer : changes.referer
  if (userAgent !== null) headers['user-agent'] = userAgent
  if (referer !== null) headers['referer'] = referer
  Object.assign(headers, plan.headers)
  if (userAgent === BOTS.googlebot && !Object.hasOwn(headers, 'x-forwarded-for')) {
    headers['x-forwarded-for'] = GOOGLEBOT_IP
  }
  if (changes.cookie) headers['cookie'] = changes.cookie
  return headers
}

/**
 * Whether a mislabelled body is a page: servers do send HTML as plain text.
 *
 * @param {import('./http.mjs').Download} download
 * @returns {boolean}
 */
const looksLikeHtml = (download) =>
  download.contentType === 'text/plain' &&
  /^\s*(<!doctype html|<html|<head|<body)/i.test(download.text)

/**
 * The address of a page's AMP version, where it names one.
 *
 * @param {string} html
 * @param {string} url
 * @returns {string | null}
 */
const ampVersionOf = (html, url) => {
  for (const tag of html.match(/<link\b[^>]*>/gi) ?? []) {
    if (!/\brel\s*=\s*["']?amphtml\b/i.test(tag)) continue
    const href = /\bhref\s*=\s*("([^"]*)"|'([^']*)'|([^\s>]+))/i.exec(tag)
    const value = href?.[2] ?? href?.[3] ?? href?.[4]
    if (value === undefined || value === '') continue
    try {
      const resolved = new URL(value, url)
      return /^https?:$/.test(resolved.protocol) && resolved.href !== url ? resolved.href : null
    } catch {
      return null
    }
  }
  return null
}

/**
 * Why a request could not be made.
 *
 * @param {unknown} error
 * @param {AbortSignal} deadline
 * @returns {string | null} null when the failure was the caller's own doing and the reading should just stop
 */
const requestFailure = (error, deadline) => {
  if (deadline.aborted === true) return null
  if (error instanceof Error) {
    if (error.name === 'TimeoutError' || error.name === 'AbortError') return 'the request timed out'
    return `the site could not be reached (${error.cause instanceof Error ? error.cause.message : error.message})`
  }
  return 'the site could not be reached'
}

/**
 * Build the reader.
 *
 * @param {{
 *   fetch: import('./http.mjs').Fetcher,
 *   rules: import('./bpc.mjs').BpcIndex,
 *   archives: { newest(url: string, signal?: AbortSignal): Promise<import('./archives.mjs').ArchiveCopy | null> },
 *   pdf: (path: string) => Promise<import('./pdf.mjs').PdftotextResult>,
 *   tmp: string,
 *   budgetMs?: number,
 *   maxChars?: number,
 * }} deps
 */
export const createPageReader = ({
  fetch,
  rules,
  archives,
  pdf,
  tmp,
  budgetMs = BUDGET_MS,
  maxChars = MAX_CHARS,
}) => {
  /**
   * One page as an article, with its verdict.
   *
   * @param {string} html
   * @param {Reading['route']} route
   * @param {{ url: string, base: string, saved?: string | null, maxChars: number, plan: import('./bpc.mjs').RequestPlan, copy?: boolean }} where
   *   `copy`: an archive's copy, judged by its own text
   * @returns {Pick<Reading, 'route' | 'verdict' | 'article' | 'saved' | 'kind' | 'text'> & { why: string[] }}
   */
  const readHtml = (html, route, where) => {
    const article = extractArticle(html, where.url, { maxChars: where.maxChars, base: where.base })
    const { paywalled, why } =
      where.copy === true ? assessCopy(article) : assess(article, html, where.plan)
    const blocked = article.chars < 800 && challengeIn(html)
    return {
      route,
      verdict: blocked ? 'blocked' : paywalled ? 'paywalled' : 'ok',
      article,
      saved: where.saved ?? null,
      kind: 'html',
      text: '',
      why: blocked
        ? [
            where.copy === true
              ? 'the archived page is a challenge page, not the article'
              : 'the site answered with a challenge page instead of the article',
          ]
        : why,
    }
  }

  /**
   * Read one address.
   *
   * @param {string} url
   * @param {{ signal?: AbortSignal, maxChars?: number }} [options]
   * @returns {Promise<Reading>}
   */
  const read = async (url, { signal, maxChars: limit = maxChars } = {}) => {
    const plan = planFor(rules, url)
    /** @type {Reading} */
    const reading = {
      url,
      finalUrl: null,
      status: null,
      route: null,
      verdict: 'failed',
      kind: null,
      notes: [],
      why: [],
      article: null,
      text: '',
      saved: null,
      failure: null,
      plan,
    }
    if (!/^https?:\/\//i.test(url)) {
      return { ...reading, failure: 'Only http and https addresses can be fetched.' }
    }
    try {
      new URL(url)
    } catch {
      return { ...reading, failure: 'That is not a valid address.' }
    }
    const budget = AbortSignal.timeout(budgetMs)
    const deadline = signal === undefined ? budget : AbortSignal.any([signal, budget])
    /** @type {string[]} */
    const notes = []
    /** @type {ReturnType<typeof readHtml> | null} */
    let best = null
    /** @type {import('./http.mjs').Download | null} */
    let first = null
    const stopped = (/** @type {unknown} */ error) =>
      deadline.aborted === true
        ? `the ${budget.aborted ? 'request timed out' : 'request was aborted'}`
        : requestFailure(error, deadline)

    try {
      first = await get(fetch, url, { headers: headersFor(plan), signal: deadline })
    } catch (error) {
      const failure = stopped(error)
      if (deadline.aborted === true) {
        return {
          ...reading,
          notes,
          failure:
            budget.aborted && signal?.aborted !== true
              ? `The request timed out after ${Math.round(budgetMs / 1000)} seconds.`
              : 'The request was aborted.',
        }
      }
      notes.push(`${failure ?? 'the site could not be reached'}`)
    }

    if (first !== null) {
      reading.status = first.status
      reading.finalUrl = first.url
      const html =
        ['text/html', 'application/xhtml+xml', ''].includes(first.contentType) ||
        looksLikeHtml(first)
      if (first.status === 200 && !html) {
        const other = await readOther(first, limit)
        if (other !== null) return { ...reading, ...other, notes }
      }
      /** @type {import('./http.mjs').Download} */
      let answer = first
      if (first.status === 200 || first.truncated) {
        const found = readHtml(first.text, 'direct', {
          url: first.url,
          base: first.url,
          maxChars: limit,
          plan,
        })
        if (found.verdict === 'ok') {
          return { ...reading, ...found, notes: [...notes, ...ruleNotes(plan, 'direct')] }
        }
        best = found
      }
      if (best?.verdict === 'paywalled') {
        const amp = ampVersionOf(first.text, first.url)
        if (amp !== null) {
          try {
            const page = await get(fetch, amp, { headers: headersFor(plan), signal: deadline })
            if (page.status === 200) {
              const found = readHtml(page.text, 'amp', {
                url: amp,
                base: first.url,
                maxChars: limit,
                plan,
              })
              if (found.verdict === 'ok' || better(found, best)) {
                return {
                  ...reading,
                  ...found,
                  verdict: found.verdict === 'ok' ? 'ok' : 'paywalled',
                  notes: [
                    ...notes,
                    `the live page shows its free part: ${best.why.join('; ')}`,
                    'read from the page’s AMP version',
                  ],
                }
              }
            }
          } catch {
            notes.push('the page’s AMP version could not be read')
          }
        }
      }
      if (REFUSED.has(first.status) || best?.verdict === 'blocked') {
        notes.push(
          `the site answered HTTP ${first.status}${best?.verdict === 'blocked' ? ' with a challenge page' : ''}`,
        )
      }
      if (
        plan.userAgent !== BOTS.googlebot &&
        (REFUSED.has(first.status) || best?.verdict === 'blocked' || best?.verdict === 'paywalled')
      ) {
        try {
          answer = await get(fetch, url, {
            headers: headersFor(plan, { userAgent: BOTS.googlebot, referer: GOOGLE }),
            signal: deadline,
          })
          reading.status = answer.status
          reading.finalUrl = answer.url
        } catch (error) {
          notes.push(
            `${requestFailure(error, deadline) ?? 'the site could not be reached'} when asked as Googlebot`,
          )
          answer = first
        }
        if (answer.status === 200) {
          const found = readHtml(answer.text, 'googlebot', {
            url: answer.url,
            base: answer.url,
            maxChars: limit,
            plan,
          })
          if (found.verdict === 'ok') {
            return {
              ...reading,
              ...found,
              notes: [
                ...notes,
                `asked as Googlebot, the site let the request through`,
                ...ruleNotes(plan, 'googlebot'),
              ],
            }
          }
          if (better(found, best)) best = found
        } else if (answer !== first) {
          notes.push(`asked as Googlebot, the site answered HTTP ${answer.status}`)
        }
        if (REFUSED.has(answer.status) && first.status !== 200) {
          try {
            answer = await get(fetch, url, {
              headers: headersFor(plan, { userAgent: OWN_AGENT }),
              signal: deadline,
            })
            reading.status = answer.status
            reading.finalUrl = answer.url
          } catch (error) {
            notes.push(
              `${requestFailure(error, deadline) ?? 'the site could not be reached'} when asked with its own name`,
            )
            answer = first
          }
          if (answer.status === 200) {
            const found = readHtml(answer.text, 'agent', {
              url: answer.url,
              base: answer.url,
              maxChars: limit,
              plan,
            })
            if (found.verdict === 'ok') {
              return {
                ...reading,
                ...found,
                notes: [...notes, 'asked with its own name, the site let the request through'],
              }
            }
            if (better(found, best)) best = found
          } else if (answer !== first) {
            notes.push(`asked with its own name, the site answered HTTP ${answer.status}`)
          }
        }
      }
      const cookies = plan.cookies === 'jar' ? cookieHeader(first.setCookies, first.url, plan) : ''
      if (cookies !== '' && first.status === 200 && best?.verdict === 'paywalled') {
        try {
          answer = await get(fetch, first.url, {
            headers: headersFor(plan, { cookie: cookies }),
            signal: deadline,
          })
          reading.status = answer.status
          reading.finalUrl = answer.url
        } catch (error) {
          notes.push(
            `${requestFailure(error, deadline) ?? 'the site could not be reached'} when asked with its cookies`,
          )
          answer = first
        }
        if (answer.status === 200) {
          const found = readHtml(answer.text, 'cookies', {
            url: answer.url,
            base: answer.url,
            maxChars: limit,
            plan,
          })
          if (found.verdict === 'ok') {
            return { ...reading, ...found, notes: [...notes, ...ruleNotes(plan, 'cookies')] }
          }
          if (better(found, best)) best = found
        }
      }
    }

    if (deadline.aborted === true) {
      return {
        ...reading,
        notes,
        failure: 'The request timed out before an archive could be asked.',
      }
    }
    let copy = null
    try {
      copy = await archives.newest(url, deadline)
    } catch {
      copy = null
    }
    if (copy !== null) {
      const found = readHtml(copy.html, copy.service, {
        url: copy.url,
        base: copy.original,
        saved: copy.saved,
        maxChars: limit,
        plan,
        copy: true,
      })
      if (found.verdict === 'ok' || better(found, best)) {
        const saved = Date.parse(copy.saved)
        return {
          ...reading,
          ...found,
          verdict: found.verdict === 'ok' ? 'ok' : 'paywalled',
          notes: [
            ...notes,
            ...(best?.verdict === 'paywalled'
              ? [`the live page shows its free part: ${best.why.join('; ')}`]
              : []),
            `read from ${copy.service === 'archive.today' ? 'archive.today' : 'the Wayback Machine'}, saved ${Number.isNaN(saved) ? copy.saved : copy.saved.replace('T', ' ').replace(/:\d\dZ$/, ' UTC')}`,
          ],
        }
      }
    }
    if (best !== null) {
      const blocked = best.verdict === 'blocked'
      return {
        ...reading,
        ...best,
        verdict: blocked ? 'blocked' : 'paywalled',
        failure: blocked
          ? `The site refused the request (HTTP ${reading.status}) and no archive holds a copy.`
          : null,
        notes: [...notes, 'no archive holds a copy'],
      }
    }
    const status = reading.status
    return {
      ...reading,
      verdict: status === null ? 'failed' : REFUSED.has(status) ? 'blocked' : 'failed',
      failure:
        status === null
          ? 'Nothing was read.'
          : REFUSED.has(status)
            ? `The site refused the request (HTTP ${status}) and no archive holds a copy.`
            : status === 200
              ? 'The site returned a page with no readable text (probably one its scripts fill in a browser), and no archive holds a copy.'
              : `The site answered HTTP ${status} and no archive holds a copy.`,
      notes,
    }
  }

  /**
   * A page that is not HTML: JSON, plain text or a PDF, as text.
   *
   * @param {import('./http.mjs').Download} download
   * @param {number} limit
   * @returns {Promise<Pick<Reading, 'route' | 'verdict' | 'kind' | 'text' | 'failure'> | null>}
   */
  const readOther = async (download, limit) => {
    const cut = (/** @type {string} */ text) =>
      text.length > limit
        ? `${text.slice(0, limit)}\n\n[cut at ${limit} characters of ${text.length}]`
        : text
    if (download.contentType === 'application/json' || download.contentType.endsWith('+json')) {
      let text = download.text
      try {
        text = JSON.stringify(JSON.parse(download.text), null, 2)
      } catch {
        text = download.text
      }
      return { route: 'direct', verdict: 'ok', kind: 'json', text: cut(text), failure: null }
    }
    if (download.contentType.startsWith('text/')) {
      return {
        route: 'direct',
        verdict: 'ok',
        kind: 'text',
        text: cut(download.text.trim()),
        failure: null,
      }
    }
    if (download.contentType === 'application/pdf') {
      const path = join(tmp, `fetch-${randomBytes(6).toString('hex')}.pdf`)
      await mkdir(tmp, { recursive: true })
      await writeFile(path, download.data)
      try {
        const result = await pdf(path)
        if (result.status === 'missing') {
          return {
            route: null,
            verdict: 'failed',
            kind: 'pdf',
            text: '',
            failure:
              'This is a PDF and pdftotext is not installed; the install tool adds poppler, which provides it.',
          }
        }
        if (result.status === 'error') {
          return {
            route: null,
            verdict: 'failed',
            kind: 'pdf',
            text: '',
            failure: `pdftotext failed: ${result.message}`,
          }
        }
        const pages = pagesOf(result.text)
        return {
          route: 'direct',
          verdict: 'ok',
          kind: 'pdf',
          text: isScanned(pages) ? '' : cut(markPages(pages)),
          failure: isScanned(pages)
            ? 'This PDF is a scan with no text layer; it cannot be read as text.'
            : null,
        }
      } finally {
        await rm(path, { force: true })
      }
    }
    return {
      route: null,
      verdict: 'failed',
      kind: null,
      text: '',
      failure: `This is a ${download.contentType} file of ${download.bytes} bytes, not a page with text.`,
    }
  }

  return { read }
}

/**
 * Whether `found` says more than `best`.
 *
 * @param {{ verdict: string, article: import('./article.mjs').Article | null }} found
 * @param {{ verdict: string, article: import('./article.mjs').Article | null } | null} best
 * @returns {boolean}
 */
const better = (found, best) =>
  found.verdict !== 'blocked' &&
  (best === null || (found.article?.chars ?? 0) > (best.article?.chars ?? 0) * 1.2 + 100)

/**
 * What a rule did for the reading, for the model to know.
 *
 * @param {import('./bpc.mjs').RequestPlan} plan
 * @param {Reading['route']} route
 * @returns {string[]}
 */
const ruleNotes = (plan, route) => {
  if (route !== 'direct') return []
  if (plan.userAgent === null && Object.keys(plan.headers).length === 0 && plan.referer === null)
    return []
  const as = []
  if (plan.userAgent !== null) {
    as.push(
      `as ${plan.userAgent === BOTS.googlebot ? 'Googlebot' : plan.userAgent === BOTS.facebookbot ? 'Facebookbot' : 'a different client'}`,
    )
  }
  if (plan.referer !== null) as.push(`referred from ${plan.referer}`)
  if (as.length === 0) return []
  return [`BPC's rule for ${plan.site ?? 'the site'} had it asked ${as.join(', ')}`]
}
