import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { describe, it } from 'node:test'
import {
  BOTS,
  GOOGLE,
  indexRules,
  PACKAGE,
  planFor,
  PROJECT,
  rulesFromPackage,
} from '../src/bpc.mjs'

/** A sites.js in BPC's own shape, small enough to read. */
const SITES_JS = `
var defaultSites = {
  "* BPC settings": { domain: "###" },
  "Business Insider": { domain: "businessinsider.com", allow_cookies: 1, block_regex: /\\.piano\\.fr/, useragent: "googlebot" },
  "Advance Local": { domain: "###_usa_adv_local", group: ["al.com", "masslive.com"], allow_cookies: 1, block_regex: /\\.sophi\\.io\\//,
    exception: [{ domain: ["masslive.com"], allow_cookies: 1, useragent: "facebookbot" }] },
  "Adweek": { domain: "adweek.com", remove_cookies_select_drop: ["blaize_session"], block_regex: /x/ },
  "Groene Amsterdammer": { domain: "groene.nl", remove_cookies_select_hold: ["accept-cookies"], block_regex: /y/ },
  "MarketWatch": { domain: "marketwatch.com", allow_cookies: 1, referer_custom: "https://www.drudgereport.com/" },
  "Haaretz": { domain: "haaretz.com", allow_cookies: 1, headers_custom: {"ismobileapp": "true"}, useragent_custom: "HaaretzApp/1.0" },
  "National Geographic": { domain: "nationalgeographic.com", allow_cookies: 1, random_ip: "eu", headers_filter: /\\/magazine\\//i },
  "Wall Street Journal": { domain: "wsj.com", allow_cookies: 1, referer: "google" },
  "Plain": { domain: "plain.example", block_regex: /z/ }
};
var ext_api = chrome || browser;
var manifestData = ext_api.runtime.getManifest();
var nofix_sites_obj = { 'uk': ['thetimes.com'] };
var nofix_sites = Object.values(nofix_sites_obj).flat();
`

/** @typedef {import('../src/bpc.mjs').BpcData} BpcData */

/**
 * The rules of `sitesJs` with the update and custom tables beside them.
 *
 * @param {string} sitesJs
 * @param {Record<string, any>} [updated]
 * @param {Record<string, any>} [custom]
 * @returns {BpcData}
 */
const data = (sitesJs = SITES_JS, updated = {}, custom = {}) =>
  rulesFromPackage({ sitesJs, updated, custom, version: '4.5.1.5', sha256: 'a'.repeat(64) })

describe('bpc rules', () => {
  it('keeps only what a request can use of each rule', () => {
    const rules = data()
    assert.equal(rules.source.version, '4.5.1.5')
    assert.equal(rules.source.sha256, 'a'.repeat(64))
    const insider = rules.defaultSites['Business Insider']
    assert.deepEqual(insider, {
      domain: 'businessinsider.com',
      allow_cookies: 1,
      useragent: 'googlebot',
    })
    assert.deepEqual(rules.defaultSites['National Geographic']?.['headers_filter'], {
      regex: '\\/magazine\\/',
      flags: 'i',
    })
    assert.deepEqual(rules.defaultSites['Adweek']?.['remove_cookies_select_drop'], [
      'blaize_session',
    ])
    assert.deepEqual(rules.defaultSites['Advance Local']?.['exception'], [
      { domain: ['masslive.com'], allow_cookies: 1, useragent: 'facebookbot' },
    ])
    assert.deepEqual(rules.noFixSites, ['thetimes.com'])
  })

  it('refuses a sites file that does not evaluate', () => {
    assert.throws(() => data('var defaultSites = {;'), /sites\.js/)
  })
})

describe('rule lookup', () => {
  it('matches a subdomain of a listed site', () => {
    const plan = planFor(indexRules(data()), 'https://www.businessinsider.com/story')
    assert.equal(plan.userAgent, BOTS.googlebot)
    assert.equal(plan.referer, GOOGLE)
    assert.equal(plan.listed, true)
    assert.equal(plan.site, 'Business Insider')
  })

  it('lets an exception override the group for its own domains', () => {
    const rules = indexRules(data())
    assert.equal(planFor(rules, 'https://www.masslive.com/news/').userAgent, BOTS.facebookbot)
    assert.equal(planFor(rules, 'https://www.al.com/news/').userAgent, null)
    assert.equal(planFor(rules, 'https://www.al.com/news/').cookies, 'jar')
  })

  it('prefers the custom rule for a domain over its default', () => {
    const rules = indexRules(
      data(SITES_JS, {}, { Journal: { domain: 'wsj.com', useragent: 'facebookbot' } }),
    )
    const plan = planFor(rules, 'https://www.wsj.com/markets')
    assert.equal(plan.userAgent, BOTS.facebookbot)
    assert.equal(plan.referer, null)
    assert.equal(plan.site, 'Journal')
  })

  it('drops a default group that an update empties', () => {
    const rules = indexRules(
      data(SITES_JS, { 'Advance Local': { domain: '###_usa_adv_local', group: [], nofix: 1 } }),
    )
    assert.equal(planFor(rules, 'https://www.al.com/news/').listed, false)
    assert.equal(planFor(rules, 'https://www.masslive.com/news/').listed, false)
  })

  it('marks the sites BPC has no fix for', () => {
    const plan = planFor(indexRules(data()), 'https://www.thetimes.com/uk/article')
    assert.equal(plan.listed, true)
    assert.equal(plan.noFix, true)
  })

  it('leaves unlisted sites alone', () => {
    const plan = planFor(indexRules(data()), 'https://example.com/a/b?q=1')
    assert.deepEqual(plan, {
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
  })

  it("keeps the site's cookies only when the rule allows them", () => {
    const rules = indexRules(data())
    assert.equal(planFor(rules, 'https://plain.example/x').cookies, 'none')
    const adweek = planFor(rules, 'https://adweek.com/x')
    assert.equal(adweek.cookies, 'jar')
    assert.deepEqual(adweek.dropCookies, ['blaize_session'])
    const groene = planFor(rules, 'https://groene.nl/x')
    assert.equal(groene.cookies, 'jar')
    assert.deepEqual(groene.holdCookies, ['accept-cookies'])
  })

  it('sends the headers a rule asks for, only where its filter matches', () => {
    const rules = indexRules(data())
    const haaretz = planFor(rules, 'https://www.haaretz.com/israel-news')
    assert.equal(haaretz.userAgent, 'HaaretzApp/1.0')
    assert.deepEqual(haaretz.headers, { ismobileapp: 'true' })
    const geo = planFor(rules, 'https://www.nationalgeographic.com/magazine/article')
    assert.match(geo.headers['x-forwarded-for'] ?? '', /^185\.\d+\.\d+\.\d+$/)
    assert.deepEqual(planFor(rules, 'https://www.nationalgeographic.com/animals/').headers, {})
    assert.equal(
      planFor(rules, 'https://www.marketwatch.com/story').referer,
      'https://www.drudgereport.com/',
    )
  })

  it('reads the vendored rules and finds the sites they name', async () => {
    const vendored = JSON.parse(
      await readFile(new URL('../vendor/bpc/sites.json', import.meta.url), 'utf8'),
    )
    const rules = indexRules(/** @type {BpcData} */ (vendored))
    assert.match(vendored.source.version, /^\d+\.\d+\.\d+\.\d+$/)
    assert.match(vendored.source.sha256, /^[0-9a-f]{64}$/)
    assert.match(vendored.source.project, /bpc_uploads/)
    assert.ok(Object.keys(vendored.defaultSites).length > 500, 'the default table is present')
    assert.ok(vendored.noFixSites.length > 300, 'the no-fix list is present')
    assert.equal(planFor(rules, 'https://www.businessinsider.com/x').userAgent, BOTS.googlebot)
    const ft = planFor(rules, 'https://www.ft.com/content/abc')
    assert.equal(ft.listed, true)
    assert.equal(ft.referer, GOOGLE)
    assert.equal(planFor(rules, 'https://archive.ph/newest/https://www.ft.com/x').listed, false)
  })

  it('records the very package the fetch script pins', async () => {
    const script = await readFile(new URL('../tools/fetch-bpc.sh', import.meta.url), 'utf8')
    const pinned = /^BPC_SHA256=([0-9a-f]{64})$/m.exec(script)?.[1]
    const url = /^BPC_URL='(.+)'$/m.exec(script)?.[1]
    assert.ok(pinned !== undefined, 'the script pins a sha256')
    assert.ok(
      url !== undefined && url.endsWith(`file=${PACKAGE}`),
      'the script fetches the package the data names',
    )
    const vendored = JSON.parse(
      await readFile(new URL('../vendor/bpc/sites.json', import.meta.url), 'utf8'),
    )
    assert.equal(vendored.source.sha256, pinned)
    assert.equal(vendored.source.project, PROJECT)
    assert.equal(vendored.source.file, PACKAGE)
  })
})
