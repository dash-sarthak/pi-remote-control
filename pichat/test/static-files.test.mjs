import assert from 'node:assert/strict'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, describe, it } from 'node:test'
import { resolveStatic } from '../src/static-files.mjs'

const root = join(tmpdir(), 'pichat-static-spec')

mkdirSync(join(root, 'styles'), { recursive: true })
writeFileSync(join(root, 'index.html'), '<!doctype html>')
writeFileSync(join(root, 'app.js'), 'export {}')
writeFileSync(join(root, 'styles', 'app.css'), 'body {}')
mkdirSync(join(root, 'vendor', 'fonts'), { recursive: true })
writeFileSync(join(root, 'vendor', 'fonts', 'inter.woff2'), 'wOF2')

describe('static file resolution', () => {
  it('maps the root URL to the HTML shell', async () => {
    const found = await resolveStatic(root, '/')
    assert.equal(found?.contentType, 'text/html; charset=utf-8')
    assert.equal(found?.absolutePath, join(root, 'index.html'))
  })

  it('maps asset URLs to their files with the right content type', async () => {
    const css = await resolveStatic(root, '/styles/app.css')
    const js = await resolveStatic(root, '/app.js')
    assert.equal(css?.contentType, 'text/css; charset=utf-8')
    assert.equal(js?.contentType, 'text/javascript; charset=utf-8')
  })

  it('serves the vendored fonts the stylesheet declares', async () => {
    const font = await resolveStatic(root, '/vendor/fonts/inter.woff2')
    assert.equal(font?.contentType, 'font/woff2')
  })

  it('refuses URLs that escape the public root', async () => {
    assert.equal(await resolveStatic(root, '/../secret.txt'), null)
    assert.equal(await resolveStatic(root, '/%2e%2e/secret.txt'), null)
  })

  it('maps unknown paths to nothing', async () => {
    assert.equal(await resolveStatic(root, '/nope.html'), null)
  })

  it('refuses directories, which are not servable content', async () => {
    assert.equal(await resolveStatic(root, '/styles'), null)
  })
})

after(() => rmSync(root, { recursive: true, force: true }))
