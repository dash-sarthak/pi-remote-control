/**
 * Bypass Paywalls Clean's site rules as data the fetch tool reads.
 *
 * The extension's `sites.js` says, per site, how a request to it should be
 * shaped to be answered with the whole article: a crawler's user-agent, a
 * search engine's referrer, an empty cookie jar, a forged forwarding
 * address. That part travels: the fetch tool shapes its own requests the
 * same way. What the extension does inside the browser — blocking scripts,
 * cutting overlays out of the page — has no counterpart in a fetch.
 *
 * @typedef {Record<string, any>} Rule a site rule, pruned to what a request can use
 *
 * @typedef {{ project: string, file: string, version: string, sha256: string }} Source
 *
 * @typedef {Object} BpcData the vendored rules, as `vendor/bpc/sites.json` holds them
 * @property {Source} source
 * @property {Record<string, Rule>} defaultSites BPC's default rules, by the site's title
 * @property {Record<string, Rule>} updatedSites rules shipped to replace a default of the same title
 * @property {Record<string, Rule>} customSites rules for domains the defaults leave out or get wrong
 * @property {string[]} noFixSites domains BPC names as having no fix
 *
 * @typedef {Object} BpcIndex the rules resolved per domain, built once at startup
 * @property {Map<string, { site: string, rule: Rule }>} rules
 * @property {Set<string>} noFix
 * @property {Source | null} source
 *
 * @typedef {Object} RequestPlan how to shape a request for one page
 * @property {string | null} userAgent null: the tool's own
 * @property {string | null} referer
 * @property {Record<string, string>} headers
 * @property {'none' | 'jar'} cookies whether the site may set cookies and see them again
 * @property {string[]} dropCookies cookies never sent back
 * @property {string[] | null} holdCookies when set, the only cookies sent back
 * @property {boolean} listed whether BPC has a rule or a verdict for the site
 * @property {boolean} noFix whether BPC's verdict is that it has no fix
 * @property {string | null} site the BPC site's title
 */

import { readFile } from 'node:fs/promises'
import { runInNewContext } from 'node:vm'

/** Where the vendored rules came from. */
export const PROJECT = 'https://gitflic.ru/project/magnolia1234/bpc_uploads'

/** The release package `tools/fetch-bpc.sh` pins. */
export const PACKAGE = 'bypass_paywalls_clean-latest.xpi'

/** The crawler identities a rule can ask for, as BPC sends them. */
export const BOTS = {
  googlebot: 'Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)',
  bingbot: 'Mozilla/5.0 (compatible; bingbot/2.0; +http://www.bing.com/bingbot.htm)',
  facebookbot: 'facebookexternalhit/1.1 (+http://www.facebook.com/externalhit_uatext.php)',
}

/** The referrer Googlebot reports, and those a rule can name. */
export const GOOGLE = 'https://www.google.com/'
/** The address a request as Googlebot comes from, as BPC forwards it: a site that weighs the header takes the request for the crawler's. */
export const GOOGLEBOT_IP = '66.249.66.1'
const REFERERS = {
  google: GOOGLE,
  facebook: 'https://www.facebook.com/',
  twitter: 'https://t.co/',
}

/** The keys of a rule that shape a request; the rest is browser-only. */
const KEPT = [
  'domain',
  'group',
  'exception',
  'allow_cookies',
  'remove_cookies',
  'remove_cookies_select_drop',
  'remove_cookies_select_hold',
  'useragent',
  'useragent_custom',
  'referer',
  'referer_custom',
  'headers_custom',
  'headers_filter',
  'random_ip',
  'nofix',
  'nofix_msg',
]

/**
 * @param {unknown} value
 * @returns {value is Record<string, any>}
 */
const isRecord = (value) => typeof value === 'object' && value !== null && !Array.isArray(value)

/**
 * @param {unknown} value
 * @returns {string[]}
 */
const list = (value) =>
  typeof value === 'string'
    ? value.split(/,\s*/).filter((each) => each !== '')
    : Array.isArray(value)
      ? Array.from(value).filter((each) => typeof each === 'string')
      : []

/**
 * A value from the sandbox is a regular expression by its tag, not by
 * `instanceof`: it was created in another realm.
 *
 * @param {unknown} value
 * @returns {boolean}
 */
const isRegExp = (value) => Object.prototype.toString.call(value) === '[object RegExp]'

/**
 * A rule reduced to what a request can use, plain data of this realm so it
 * serializes and compares like any other, regular expressions written out.
 *
 * @param {unknown} rule
 * @returns {Rule}
 */
const prune = (rule) => {
  /** @type {Rule} */
  const out = {}
  if (!isRecord(rule)) return out
  for (const key of KEPT) {
    if (!Object.hasOwn(rule, key)) continue
    const value = rule[key]
    if (Array.isArray(value)) {
      out[key] = Array.from(value, (each) => (key === 'exception' ? prune(each) : each))
    } else if (isRegExp(value)) {
      out[key] = { regex: value.source, flags: value.flags }
    } else {
      out[key] = value
    }
  }
  return out
}

/**
 * @param {unknown} table
 * @returns {Record<string, Rule>}
 */
const pruneTable = (table) => {
  /** @type {Record<string, Rule>} */
  const out = {}
  if (!isRecord(table)) return out
  for (const [title, rule] of Object.entries(table)) {
    if (isRecord(rule)) out[title] = prune(rule)
  }
  return out
}

/**
 * Run BPC's `sites.js` where nothing of a browser exists but the one object
 * it reads at load, and keep what it declares.
 *
 * @param {{ sitesJs: string, updated?: Record<string, any>, custom?: Record<string, any>, version: string, sha256: string }} pkg
 * @returns {BpcData}
 * @throws {Error} when `sitesJs` does not evaluate or declares no sites
 */
export const rulesFromPackage = ({ sitesJs, updated, custom, version, sha256 }) => {
  /** @type {Record<string, unknown>} */
  const context = { chrome: { runtime: { getManifest: () => ({}) } } }
  try {
    runInNewContext(sitesJs, context, { filename: 'sites.js' })
  } catch (error) {
    throw new Error(
      `BPC's sites.js does not evaluate: ${error instanceof Error ? error.message : String(error)}`,
    )
  }
  const defaults = context['defaultSites']
  if (!isRecord(defaults)) throw new Error("BPC's sites.js declares no defaultSites")
  const noFix = context['nofix_sites']
  return {
    source: { project: PROJECT, file: PACKAGE, version, sha256 },
    defaultSites: pruneTable(defaults),
    updatedSites: pruneTable(updated ?? {}),
    customSites: pruneTable(custom ?? {}),
    noFixSites: Array.isArray(noFix) ? list(noFix) : [],
  }
}

/**
 * The domains a rule covers: its group's members, or its own domain — which
 * an exception gives as a list.
 *
 * @param {Rule} rule
 * @returns {string[]}
 */
const domainsOf = (rule) => {
  if (Array.isArray(rule['group'])) return list(rule['group'])
  const domain = rule['domain']
  if (Array.isArray(domain)) return list(domain)
  return typeof domain === 'string' && domain !== '' && !domain.startsWith('#') ? [domain] : []
}

/**
 * The titles and domains the custom table takes out of the defaults.
 *
 * @param {Record<string, Rule>} custom
 * @returns {Set<string>}
 */
const removed = (custom) => {
  /** @type {Set<string>} */
  const out = new Set()
  for (const [title, rule] of Object.entries(custom)) {
    if (rule['domain'] === '###') list(rule['cs_code']).forEach((each) => out.add(each))
    if (title.startsWith('###')) out.add(title)
  }
  return out
}

/**
 * Resolve BPC's three tables into one rule per domain, the way the
 * extension's own setup does: an update replaces the default of the same
 * title, a custom rule replaces the default for its domain, an exception
 * replaces a group's rule for the domains it names, and `nofix` takes the
 * domain out altogether.
 *
 * @param {BpcData | null} data
 * @returns {BpcIndex}
 */
export const indexRules = (data) => {
  /** @type {BpcIndex} */
  const index = {
    rules: new Map(),
    noFix: new Set(data?.noFixSites ?? []),
    source: data?.source ?? null,
  }
  if (data === null) return index
  /**
   * @param {string} domain
   * @param {Rule} rule
   * @param {string} site
   */
  const put = (domain, rule, site) => {
    if (rule['nofix']) {
      index.noFix.add(domain)
      index.rules.delete(domain)
    } else {
      index.rules.set(domain, { site, rule })
    }
  }
  const gone = removed(data.customSites)
  /**
   * @param {string} domain
   * @returns {{ site: string, rule: Rule } | null}
   */
  const customFor = (domain) => {
    for (const [title, rule] of Object.entries(data.customSites)) {
      if (rule['domain'] === domain && !gone.has(title) && !gone.has(domain))
        return { site: title, rule }
    }
    return null
  }
  for (const [site, base] of Object.entries(data.defaultSites)) {
    const update = data.updatedSites[site]
    const rule = update ?? base
    if (gone.has(site) || gone.has(base['domain'] ?? '')) continue
    const domains = domainsOf(rule)
    if (update !== undefined) {
      for (const dropped of domainsOf(base)) {
        if (!domains.includes(dropped)) index.rules.delete(dropped)
      }
    }
    for (const domain of domains) {
      let effective = rule
      if (update === undefined) {
        for (const exception of Array.isArray(base['exception']) ? base['exception'] : []) {
          if (domainsOf(exception).includes(domain)) effective = exception
        }
      }
      const custom = customFor(domain)
      put(domain, custom?.rule ?? effective, custom?.site ?? site)
    }
  }
  for (const [site, rule] of Object.entries(data.customSites)) {
    for (const domain of domainsOf(rule)) {
      if (!gone.has(site) && !gone.has(domain)) put(domain, rule, site)
    }
  }
  return index
}

/**
 * The vendored rules, indexed. A missing file leaves the index empty: the
 * tool still fetches, only without BPC's help; a file that will not parse
 * is a bug to surface at startup.
 *
 * @param {string} file
 * @returns {Promise<{ index: BpcIndex, vendored: boolean }>}
 */
export const readRules = async (file) => {
  let text
  try {
    text = await readFile(file, 'utf8')
  } catch (error) {
    if (/** @type {NodeJS.ErrnoException} */ (error).code === 'ENOENT') {
      return { index: indexRules(null), vendored: false }
    }
    throw error
  }
  return { index: indexRules(/** @type {BpcData} */ (JSON.parse(text))), vendored: true }
}

/**
 * @param {unknown} filter
 * @param {string} url
 * @returns {boolean}
 */
const matches = (filter, url) => {
  try {
    if (filter instanceof RegExp) return filter.test(url)
    if (typeof filter === 'string') return new RegExp(filter).test(url)
    if (isRecord(filter) && typeof filter['regex'] === 'string') {
      return new RegExp(filter['regex'], String(filter['flags'] ?? '')).test(url)
    }
  } catch {
    return false
  }
  return false
}

/**
 * A forwarding address for sites that trust the header: BPC's own scheme,
 * a European one or a private one when the rule says so.
 *
 * @param {unknown} kind
 * @returns {string}
 */
const randomIp = (kind) => {
  const low = kind === 'eu' ? 185 : kind === 'private_lan' ? 10 : 0
  const high = kind === 'eu' ? 185 : kind === 'private_lan' ? 10 : 223
  const octet = (/** @type {number} */ max) => 1 + Math.floor(Math.random() * max)
  return `${low + octet(high - low + 1) - 1}.${octet(255)}.${octet(255)}.${octet(255)}`
}

/**
 * A fresh plan for a site BPC says nothing about; fresh, so no plan's
 * headers ever show up in another's.
 *
 * @returns {RequestPlan}
 */
const unlisted = () => ({
  userAgent: null,
  referer: null,
  headers: {},
  cookies: 'none',
  dropCookies: [],
  holdCookies: null,
  listed: false,
  noFix: false,
  site: null,
})

/**
 * How to request one page, by its site's rule.
 *
 * @param {BpcIndex} index
 * @param {string} url
 * @returns {RequestPlan}
 */
export const planFor = (index, url) => {
  let host
  try {
    host = new URL(url).hostname.toLowerCase()
  } catch {
    return unlisted()
  }
  const labels = host.split('.')
  for (let i = 0; i < labels.length; i++) {
    const domain = labels.slice(i).join('.')
    const found = index.rules.get(domain)
    if (found !== undefined) return planOf(found.rule, found.site, url)
    if (index.noFix.has(domain)) return { ...unlisted(), listed: true, noFix: true }
  }
  return unlisted()
}

/**
 * @param {Rule} rule
 * @param {string} site
 * @param {string} url
 * @returns {RequestPlan}
 */
const planOf = (rule, site, url) => {
  const plan = { ...unlisted(), listed: true, site }
  const drop = list(rule['remove_cookies_select_drop'])
  const hold = Array.isArray(rule['remove_cookies_select_hold'])
    ? list(rule['remove_cookies_select_hold'])
    : null
  plan.cookies =
    rule['allow_cookies'] || rule['remove_cookies'] || drop.length > 0 || hold ? 'jar' : 'none'
  plan.dropCookies = drop
  plan.holdCookies = hold
  const filter = rule['headers_filter']
  if (filter !== undefined && !matches(filter, url)) return plan
  if (typeof rule['useragent'] === 'string') {
    plan.userAgent = BOTS[/** @type {keyof typeof BOTS} */ (rule['useragent'])] ?? null
    if (rule['useragent'] === 'googlebot') plan.referer = GOOGLE
  } else if (typeof rule['useragent_custom'] === 'string') {
    plan.userAgent = rule['useragent_custom']
  }
  if (typeof rule['referer'] === 'string') {
    plan.referer = REFERERS[/** @type {keyof typeof REFERERS} */ (rule['referer'])] ?? null
  }
  if (typeof rule['referer_custom'] === 'string') plan.referer = rule['referer_custom']
  if (isRecord(rule['headers_custom'])) {
    for (const [name, value] of Object.entries(rule['headers_custom'])) {
      if (typeof value === 'string') plan.headers[name] = value
    }
  }
  if (typeof rule['random_ip'] === 'string')
    plan.headers['x-forwarded-for'] = randomIp(rule['random_ip'])
  return plan
}
