/**
 * The page an artifact runs in: react artifacts get the vendored react,
 * react-dom and babel builds and a bootstrap that renders their default
 * export; html artifacts are served verbatim. Served with
 * `ARTIFACT_CSP` so an artifact is sandboxed away from the app origin and
 * the network no matter where it is mounted from.
 */

/** The vendored builds an artifact page loads, under /vendor/artifact. */
const VENDOR = ['react.production.min.js', 'react-dom.production.min.js', 'babel.min.js']

/**
 * Every artifact page is served behind this policy: an opaque origin that
 * may run scripts (babel transforms with eval) but cannot fetch anything
 * — not pi-serve's API, not the internet.
 */
export const ARTIFACT_CSP =
  "sandbox allow-scripts; default-src 'none'; script-src 'self' 'unsafe-inline' 'unsafe-eval'; style-src 'unsafe-inline'; img-src 'self' data:; connect-src 'none'; base-uri 'none'"

/**
 * The runner for a react artifact: transform the payload's code (JSX and
 * `import React …` both work), run it with react on scope, and render its
 * default export into #root. Failures land on the page, never as a blank
 * screen.
 */
export const ARTIFACT_BOOTSTRAP = `(() => {
  const fail = (message) => {
    document.body.textContent = message
  }
  try {
    const payload = JSON.parse(document.getElementById('artifact-code').textContent)
    const require = (name) => {
      const mod = { react: React, 'react-dom': ReactDOM }[name]
      if (mod === undefined) throw new Error('the artifact can only import react and react-dom, not ' + name)
      return mod
    }
    const module = { exports: {} }
    const source = Babel.transform(payload.code, {
      presets: [['env', { targets: { esmodules: true } }], 'react'],
    }).code
    new Function('React', 'ReactDOM', 'require', 'module', 'exports', source)(
      React,
      ReactDOM,
      require,
      module,
      module.exports,
    )
    const component = module.exports.default ?? module.exports
    if (typeof component !== 'function') {
      fail('The artifact did not export a component. Add \`export default\` before its main function.')
      return
    }
    ReactDOM.createRoot(document.getElementById('root')).render(React.createElement(component))
  } catch (error) {
    fail(String(error))
  }
})()`

/**
 * Escape text for safe use inside an HTML element or attribute.
 *
 * @param {string} text
 * @returns {string}
 */
const escapeHtml = (text) =>
  text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')

/**
 * The document body for an artifact: react gets the shell that runs it,
 * html is the artifact itself.
 *
 * @param {{ title: string, language: 'react' | 'html', source: string }} artifact
 * @returns {string} the full HTML document
 */
export const artifactDocument = (artifact) => {
  if (artifact.language === 'html') return artifact.source
  const payload = JSON.stringify({ code: artifact.source }).replaceAll('<', '\\u003c')
  return [
    '<!doctype html>',
    '<html>',
    '<head>',
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    `<title>${escapeHtml(artifact.title)}</title>`,
    '<style>html,body{margin:0;padding:0;font-family:system-ui,sans-serif}#root{padding:8px}</style>',
    ...VENDOR.map((file) => `<script src="/vendor/artifact/${file}"></script>`),
    '</head>',
    '<body>',
    '<div id="root"></div>',
    `<script type="application/json" id="artifact-code">${payload}</script>`,
    `<script>${ARTIFACT_BOOTSTRAP}</script>`,
    '</body>',
    '</html>',
  ].join('\n')
}
