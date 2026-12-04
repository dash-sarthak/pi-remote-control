import { stat } from 'node:fs/promises'
import { extname, resolve, sep } from 'node:path'

const contentTypes = new Map([
  ['.html', 'text/html; charset=utf-8'],
  ['.css', 'text/css; charset=utf-8'],
  ['.js', 'text/javascript; charset=utf-8'],
  ['.svg', 'image/svg+xml'],
  ['.png', 'image/png'],
  ['.woff2', 'font/woff2'],
])

/**
 * Resolve a request URL path to a servable file under the public root.
 *
 * @param {string} publicDir absolute root all served files must stay inside
 * @param {string} urlPath decoded request path, starting with "/"
 * @returns {Promise<{absolutePath: string, contentType: string} | null>}
 *   the file to serve, or null when the path escapes the root, names a
 *   directory, or does not exist.
 */
export const resolveStatic = async (publicDir, urlPath) => {
  const root = resolve(publicDir)
  const relative = urlPath === '/' ? 'index.html' : urlPath.slice(1)
  const absolutePath = resolve(root, relative)
  if (absolutePath !== root && !absolutePath.startsWith(root + sep)) return null

  const contentType = contentTypes.get(extname(absolutePath))
  if (contentType === undefined) return null

  const stats = await stat(absolutePath).catch(() => null)
  if (stats === null || !stats.isFile()) return null
  return { absolutePath, contentType }
}
