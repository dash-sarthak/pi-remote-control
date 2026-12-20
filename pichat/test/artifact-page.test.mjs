import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
import vm from 'node:vm'
import { describe, it } from 'node:test'
import { ARTIFACT_BOOTSTRAP, ARTIFACT_CSP, artifactDocument } from '../src/artifact-page.mjs'

/** @type {{ id: string, title: string, language: 'react' | 'html', dir: string, source: string }} */
const reactArtifact = {
  id: 'a1',
  title: 'Leaf',
  language: 'react',
  dir: '/tmp/unused',
  source: 'export default () => <p>hi</p>',
}

describe('the artifact page', () => {
  it('wraps a react artifact with the vendored react, react-dom and babel', () => {
    const html = artifactDocument(reactArtifact)
    for (const vendor of ['react.production.min.js', 'react-dom.production.min.js', 'babel.min.js'])
      assert.ok(html.includes(`/vendor/artifact/${vendor}`), `loads ${vendor}`)
    assert.ok(html.includes('<div id="root"></div>'), 'has a mount point')
  })

  it('carries the code as JSON data, never as a raw script body', () => {
    const html = artifactDocument(reactArtifact)
    assert.ok(html.includes('\\u003cp>hi\\u003c/p>'), 'the escaped source is embedded')
    assert.ok(!html.includes('export default () => <p>hi</p>'), 'the raw source is not')
  })

  it("keeps a `</script>` in the code from ending the page's script early", () => {
    const html = artifactDocument({
      ...reactArtifact,
      source: 'const x = "</script>"\nexport default () => <p>{x}</p>',
    })
    assert.ok(html.includes('\\u003c/script>'), 'the sequence is escaped')
    assert.ok(!html.includes('"</script>"'), 'the raw sequence is gone')
  })

  it('serves an html artifact verbatim as its page', () => {
    const source = '<!doctype html><p>clock</p><script>tick()</script>'
    assert.equal(artifactDocument({ ...reactArtifact, language: 'html', source }), source)
  })

  it('titles the page with the escaped artifact title', () => {
    const html = artifactDocument({ ...reactArtifact, title: '<script>alert(1)</script>' })
    assert.ok(!html.includes('<script>alert(1)'), 'the title is not raw markup')
    assert.ok(html.includes('&lt;script&gt;'), 'the title is escaped')
  })

  it('denies the artifact the network and the app origin, but lets babel transform', () => {
    assert.match(ARTIFACT_CSP, /sandbox allow-scripts/)
    assert.ok(!/allow-same-origin/.test(ARTIFACT_CSP), 'the artifact gets no origin')
    assert.match(ARTIFACT_CSP, /connect-src 'none'/)
    assert.match(ARTIFACT_CSP, /default-src 'none'/)
    assert.match(ARTIFACT_CSP, /script-src[^;]*'unsafe-eval'/, 'babel transforms with eval')
    assert.match(ARTIFACT_CSP, /script-src[^;]*'self'/, 'the vendored builds load')
  })
})

describe('the artifact bootstrap', () => {
  const vendor = fileURLToPath(new URL('../public/vendor/artifact/', import.meta.url))

  /**
   * Run the real bootstrap in a context with the real vendored react,
   * react-dom and babel; only the DOM is stubbed, and createRoot records
   * what it is asked to render.
   * @param {{ code: string }} input
   */
  const runBootstrap = ({ code }) => {
    const context = {
      console,
      self: /** @type {unknown} */ (null),
      window: /** @type {unknown} */ (null),
      document: {
        getElementById: (/** @type {string} */ id) =>
          id === 'artifact-code' ? { textContent: JSON.stringify({ code }) } : { id },
        body: { textContent: '' },
      },
      ReactDOM: /** @type {{ createRoot(el: unknown): { render(vnode: unknown): void } }} */ ({}),
    }
    context.self = context
    context.window = context
    vm.createContext(context)
    context.self = context
    context.window = context
    vm.createContext(context)
    for (const file of ['react.production.min.js', 'react-dom.production.min.js', 'babel.min.js'])
      vm.runInContext(readFileSync(join(vendor, file), 'utf8'), context, { filename: file })
    context.document = {
      getElementById: (/** @type {string} */ id) =>
        id === 'artifact-code' ? { textContent: JSON.stringify({ code }) } : { id },
      body: { textContent: '' },
    }
    let rendered = /** @type {{ vnode: unknown, el: unknown } | null} */ (null)
    context.ReactDOM.createRoot = (/** @type {unknown} */ el) => ({
      render: (/** @type {unknown} */ vnode) => {
        rendered = { vnode, el }
      },
    })
    vm.runInContext(ARTIFACT_BOOTSTRAP, context, { filename: 'bootstrap.js' })
    return {
      context,
      rendered,
      page: /** @type {{ textContent: string }} */ (context.document.body),
    }
  }

  it('transforms the code and renders its default export with createRoot', () => {
    const { rendered } = runBootstrap({ code: 'export default () => <p>hello</p>' })
    assert.ok(rendered, 'createRoot rendered something')
    if (rendered === null) return
    const component = /** @type {{ type: () => unknown }} */ (rendered.vnode).type
    assert.equal(
      /** @type {{ props: { children: string } }} */ (component()).props.children,
      'hello',
    )
  })

  it('shims react imports, so the model can write them naturally', () => {
    const { rendered } = runBootstrap({
      code: "import React from 'react'\nimport { createRoot } from 'react-dom'\nexport default () => <b>yes</b>",
    })
    assert.ok(rendered, 'createRoot rendered something')
  })

  it('says so on the page when the code exports no component', () => {
    const { page } = runBootstrap({ code: 'export const a = 1' })
    assert.match(page.textContent, /did not export a component/)
  })

  it('says so on the page when the code cannot run', () => {
    const { page } = runBootstrap({ code: 'export default () => {' })
    assert.match(page.textContent, /SyntaxError|TransformError|Error/)
  })
})
