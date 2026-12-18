import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { extractArticle, paywallScriptIn, subscriptionPrompt } from '../src/article.mjs'

const URL_ = 'https://www.example.com/news/housing-costs'

/** An article page with everything around it a real one has. */
const PAGE = `<!doctype html>
<html lang="en-GB">
<head>
<title>The real cost of housing | The Example</title>
<meta property="og:title" content="The real cost of housing">
<meta property="og:description" content="Rents have risen for nine years.">
<meta property="og:site_name" content="The Example">
<meta property="article:published_time" content="2026-12-14T05:00:00Z">
<meta name="author" content="Ada Lovelace">
<script type="application/ld+json">
{"@context":"https://schema.org","@type":"NewsArticle","headline":"The real cost of housing","datePublished":"2026-12-14T05:00:00Z","author":[{"@type":"Person","name":"Ada Lovelace"}],"publisher":{"@type":"Organization","name":"The Example"},"isAccessibleForFree":true}
</script>
<script src="https://cdn.example.com/analytics.js"></script>
</head>
<body>
<nav><a href="/">Home</a> <a href="/news">News</a> <a href="/culture">Culture</a></nav>
<header id="masthead"><a href="/">The Example</a><a href="/subscribe">Subscribe</a></header>
<article>
  <h1>The real cost of housing</h1>
  <p class="byline">By <a href="/authors/ada">Ada Lovelace</a></p>
  <p>Rents in the capital have risen for nine straight years, according to the survey, which covered 40 cities, and analysts expect the trend to continue as supply lags demand across the country.</p>
  <h2>Why supply lags</h2>
  <p>Construction <a href="/p/building-permits-2026">permits</a> fell 12% <em>last year</em>, the lowest since <strong>2011</strong>, while land prices rose by a third in the same period.</p>
  <ul><li>Land costs</li><li>Interest rates</li><li>Slow permitting</li></ul>
  <blockquote><p>“Housing is the slowest market to correct,” the report said.</p></blockquote>
  <pre><code>permits = 0.88 * last_year</code></pre>
  <table><tr><th>City</th><th>Change</th></tr><tr><td>Berlin</td><td>+4%</td></tr></table>
  <figure><img src="/img/rents.png" alt="Rents by city"><figcaption>Rents rose in every city surveyed</figcaption></figure>
  <p>Many young families are priced out entirely, and the survey's authors say that only a step change in building could turn the tide before 2030, assuming demand keeps growing.</p>
</article>
<aside class="related-articles"><h3>Related</h3><p><a href="/x">Something else entirely</a></p><p><a href="/y">Another thing to read</a></p></aside>
<div class="share-buttons"><a href="/share">Share</a> <a href="/mail">Email</a></div>
<div class="newsletter-signup"><p>Get the morning headlines in your inbox every day, plus the best of the weekend's long reads.</p></div>
<footer><p>© The Example 2026. <a href="/privacy">Privacy policy</a></p></footer>
</body></html>`

/** A paragraph long enough to be taken seriously by the scorer.
 * @param {string} seed */
const para = (seed) =>
  `${seed} rents have risen for nine straight years, according to the survey, which covered forty cities, and analysts expect the trend to continue as supply lags demand across the country.`

describe('article extraction', () => {
  it("reads the title, site, byline and date from the page's metadata", () => {
    const article = extractArticle(PAGE, URL_)
    assert.equal(article.title, 'The real cost of housing')
    assert.equal(article.site, 'The Example')
    assert.equal(article.byline, 'Ada Lovelace')
    assert.equal(article.published, '2026-12-14T05:00:00.000Z')
    assert.equal(article.description, 'Rents have risen for nine years.')
    assert.equal(article.lang, 'en-GB')
  })

  it('falls back from structured data to the title tag, then to the first heading', () => {
    const head = '<meta property="og:title" content="From og:title">'
    assert.equal(
      extractArticle(
        `<html><head><title>Tag title</title>${head}</head><body><p>${para('a')}</p></body></html>`,
        URL_,
      ).title,
      'From og:title',
    )
    assert.equal(
      extractArticle(
        `<html><head><title>Tag title</title></head><body><p>${para('b')}</p></body></html>`,
        URL_,
      ).title,
      'Tag title',
    )
    assert.equal(
      extractArticle(`<html><body><h1>Only a heading</h1><p>${para('c')}</p></body></html>`, URL_)
        .title,
      'Only a heading',
    )
    assert.equal(extractArticle('<html><body><p></p></body></html>', URL_).title, null)
  })

  it('takes the site name from the hostname when the page offers none', () => {
    const article = extractArticle(
      `<html><head><title>T</title></head><body><p>${para('a')}</p></body></html>`,
      'https://news.example.co.uk/story',
    )
    assert.equal(article.site, 'news.example.co.uk')
  })

  it('keeps the article and drops navigation, sharing, related links and the footer', () => {
    const { body } = extractArticle(PAGE, URL_)
    for (const noise of [
      'Home',
      'Subscribe',
      'Related',
      'Something else',
      'Share',
      'Email',
      'inbox',
      'Privacy',
    ]) {
      assert.ok(!body.includes(noise), `body must not contain "${noise}"`)
    }
    assert.ok(!body.includes('By <a'), 'the byline belongs to the metadata, not the body')
    assert.ok(
      !body.includes('# The real cost of housing'),
      'a heading equal to the title is not repeated',
    )
  })

  it('writes headings, emphasis, links, lists, quotes, code, tables and captions as markdown', () => {
    const { body } = extractArticle(PAGE, URL_)
    assert.equal(
      body,
      [
        'Rents in the capital have risen for nine straight years, according to the survey, which covered 40 cities, and analysts expect the trend to continue as supply lags demand across the country.',
        '## Why supply lags',
        'Construction [permits](https://www.example.com/p/building-permits-2026) fell 12% *last year*, the lowest since **2011**, while land prices rose by a third in the same period.',
        '- Land costs\n- Interest rates\n- Slow permitting',
        '> “Housing is the slowest market to correct,” the report said.',
        '```\npermits = 0.88 * last_year\n```',
        '| City | Change |\n| --- | --- |\n| Berlin | +4% |',
        '![Rents by city](https://www.example.com/img/rents.png)',
        '*Rents rose in every city surveyed*',
        "Many young families are priced out entirely, and the survey's authors say that only a step change in building could turn the tide before 2030, assuming demand keeps growing.",
      ].join('\n\n'),
    )
  })

  it('joins an article split across sibling sections', () => {
    const html = `<html><body><div id="story"><div class="part"><p>${para('First part:')}</p><p>${para('More of the first')}</p></div><div class="part"><p>${para('Second part:')}</p><p>${para('More of the second')}</p></div></div><aside class="most-read"><p>${para('A teaser')}</p></aside></body></html>`
    const { body } = extractArticle(html, URL_)
    assert.ok(body.includes('First part:'))
    assert.ok(body.includes('Second part:'))
    assert.ok(
      !body.includes('A teaser'),
      'a link-free sibling with an unrelated paragraph stays out',
    )
  })

  it('reads every paragraph when each is wrapped in a component of its own', () => {
    const wrapped = (/** @type {string} */ text) =>
      `<div class="Grid-styles__GridStyled-sc-70d90311-0"><div class="GridItem-styles__GridItemStyled-sc-6cc20e4a-0"><p>${text}</p></div></div>`
    const html = `<html><head><title>Components</title></head><body><main><article><div><div data-component="text-block" class="Container-styles__ContainerStyled-sc-8b855a6c-0">${wrapped(para('First'))}${wrapped(para('Second'))}${wrapped(para('Third'))}</div></div></article></main></body></html>`
    const { body } = extractArticle(html, URL_)
    assert.equal(body, [para('First'), para('Second'), para('Third')].join('\n\n'))
  })

  it('takes the long articleBody from structured data when the visible text is cut short', () => {
    const full = `${para('First paragraph.')} \n\n ${para('Second paragraph.')} \n\n ${para('Third paragraph.')}`
    const html = `<html><head><script type="application/ld+json">{"@type":"NewsArticle","headline":"Behind the wall","articleBody":${JSON.stringify(full)},"isAccessibleForFree":false}</script></head><body><article><h1>Behind the wall</h1><p>Rents have risen for nine straight years, according to the survey.</p><p>Subscribe to continue reading.</p></article></body></html>`
    const article = extractArticle(html, URL_)
    assert.ok(article.body.includes('Third paragraph.'))
    assert.equal(article.free, false)
    assert.equal(article.byline, null)
  })

  it('prefers the formatted article over a structured body that is not much longer', () => {
    const paragraphs = Array.from({ length: 6 }, (_, i) => para(`Paragraph ${i + 1}`))
    const structured = `${paragraphs.join(' ')} Photo credit: Example. Also read: Something else entirely, in another part of the paper.`
    const html = `<html><head><script type="application/ld+json">{"@type":"NewsArticle","headline":"Formatted","articleBody":${JSON.stringify(structured)}}</script></head><body><article><h1>Formatted</h1>${paragraphs.map((each) => `<p>${each}</p>`).join('')}</article></body></html>`
    const { body } = extractArticle(html, URL_)
    assert.equal(body, paragraphs.join('\n\n'))
  })

  it('does not stack emphasis marks', () => {
    const html = `<html><body><article><p>${para('Lead')}</p><p><strong><em>Bold italic</em></strong> then <strong><strong>double bold</strong></strong> then <a href="/x"><strong>a bold link</strong></a>.</p></article></body></html>`
    const { body } = extractArticle(html, URL_)
    assert.ok(
      body.includes(
        '**Bold italic** then **double bold** then [**a bold link**](https://www.example.com/x).',
      ),
      body,
    )
  })

  it('reads a page whose text sits directly in divs with no paragraphs', () => {
    const html = `<html><body><div class="menu">Home News Sport</div><div id="content"><div>${para('Line one')}</div><br><div>${para('Line two')}</div></div></body></html>`
    const { body } = extractArticle(html, URL_)
    assert.ok(body.includes('Line one'))
    assert.ok(body.includes('Line two'))
    assert.ok(!body.includes('Home News Sport'))
  })

  it('cuts a long body at a block boundary and says so', () => {
    const whole = extractArticle(PAGE, URL_)
    const cut = extractArticle(PAGE, URL_, { maxChars: 500 })
    assert.equal(cut.truncated, true)
    assert.equal(cut.chars, whole.chars)
    assert.ok(cut.body.length <= 500, `cut body is ${cut.body.length} characters`)
    assert.ok(whole.body.startsWith(cut.body), 'the cut body is the start of the whole one')
    assert.equal(whole.truncated, false)
  })

  it("starts at archive.today's content block, leaving its toolbar out", () => {
    const html = `<html><head><title>Housing again</title></head><body><div class="ais912-toolbar"><div style="display:table-row">archived 14 Dec 2026 04:45:33 UTC archive.today webpage capture Saved from history prior next All snapshots from host www.example.com Webpage Screenshot share download .zip report bug or abuse Buy me a coffee Reddit VKontakte Twitter Pinboard short link long link markdown html code</div></div><div id="CONTENT" style="background-color:white;width:1024px"><div lang="en"><article><p>${para('From the archive')}</p></article></div></div><script>window.parent.postMessage('scroll', '*')</script></body></html>`
    const { body, title } = extractArticle(
      html,
      'https://archive.ph/20261214044533/https://www.example.com/news/housing-costs',
    )
    assert.equal(title, 'Housing again')
    assert.ok(body.includes('From the archive'))
    assert.ok(!body.includes('webpage capture'))
    assert.ok(!body.includes('Buy me a coffee'))
  })

  it('reads the article when every paragraph is a styled div, as archive.today saves them', () => {
    const styled = (/** @type {string} */ text) =>
      `<div style="display:block;margin-block-end:24px;margin-bottom:24px;" >${text}</div>`
    const html = `<html><head><title>Styled</title></head><body><div id="CONTENT"><div><div>${styled(para('Lead paragraph'))}${styled(para('Second paragraph'))}${styled(para('Third paragraph'))}</div></div><div><div style="display:block">${styled('Short comment by a reader')}</div><div style="display:block">${styled('Another short comment')}</div></div></div></body></html>`
    const { body } = extractArticle(html, 'https://archive.ph/20261214044533/https://example.com/a')
    assert.ok(body.includes('Lead paragraph'))
    assert.ok(body.includes('Third paragraph'))
    assert.ok(!body.includes('Short comment'))
  })

  it('drops the chrome lines a page scatters through the article', () => {
    const html = `<html><head><title>Scattered</title></head><body><article><p>Advertisement</p><p>${para('First')}</p><p class="ad">Advertisement — story continues below</p><p>${para('Second')}</p><p>Skip Advertisement</p><p>${para('Third')}</p><h2>Related Content</h2><aside>More from The Example</aside></article></body></html>`
    const { body } = extractArticle(html, URL_)
    assert.equal(body, [para('First'), para('Second'), para('Third')].join('\n\n'))
  })

  it('returns an empty body rather than failing on a page with no text', () => {
    const article = extractArticle('<html><body><div></div><script>1</script></body></html>', URL_)
    assert.equal(article.body, '')
    assert.equal(article.chars, 0)
    assert.equal(article.free, null)
  })
})

describe('paywall signals', () => {
  it("recognises a paywall in the page's machinery, not in its prose", () => {
    assert.equal(
      paywallScriptIn('<script src="https://cdn.tinypass.com/x/piano.min.js"></script>'),
      true,
    )
    assert.equal(paywallScriptIn('<div class="paywall-gate">Subscribe</div>'), true)
    assert.equal(paywallScriptIn('<body class="art articlepaywall pw-long"><p>x</p></body>'), true)
    assert.equal(
      paywallScriptIn('<script src="https://assets.poool.fr/authorizer.js"></script>'),
      true,
    )
    assert.equal(paywallScriptIn(PAGE), false)
    const aboutPaywalls = `<html><body><article><p>${para('The debate over the paywall')} ${para('Newspapers that put up a paywall')} ${para('A regwall is different')}</p></article></body></html>`
    assert.equal(paywallScriptIn(aboutPaywalls), false)
  })

  it('recognises a subscription prompt at the end of the text, not inside the article', () => {
    const article = `${para('The government')} \n\n ${para('Ministers')} \n\n ${para('The opposition')}`
    const prompt = 'Continue reading with a subscription. Already a subscriber? Log in.'
    assert.equal(subscriptionPrompt(`${article}\n\n${prompt}`), true)
    assert.equal(subscriptionPrompt(`${article.slice(0, 200)} ${prompt} ${article}`), false)
    assert.equal(
      subscriptionPrompt(`${article}\n\nSubscribe to our newsletter for more stories.`),
      false,
    )
  })
})
