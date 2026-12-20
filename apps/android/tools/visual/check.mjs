#!/usr/bin/env node
/**
 * The visual check: does Pi RC draw a chat exactly as PiChat does?
 *
 * One real conversation, drawn twice in the same headless Firefox at
 * PiChat's phone viewport, compared pixel for pixel:
 *
 * - Pi RC: the app as the APK ships it (assets/, the compiled client),
 *   paired with a real bridge (pinned pi, scripted model: the bridge's
 *   test/support/scripted-bridge-cli.ts playing conversation.json),
 *   booting, then opening the chat the way a finger does (shell.js clicks
 *   its drawer row). Only the Java shell is stood in for: `shellBridge`
 *   answers with the paired secret.
 * - PiChat: the reference checkout's own state.js, render.js and styles
 *   (pichat-chat.html), fed by pi-serve's own src/pi-sessions.mjs mapping of
 *   the same pi messages and stats.
 *
 * Writes pichat.png, pirc.png and diff.png to the output folder and exits
 * 0 when every pixel matches, 1 when any differs or the app fails to boot.
 *
 * Usage: node tools/visual/check.mjs [--reference <pichat checkout>] [--out <dir>]
 * (default reference: $PICHAT_REFERENCE or ~/Projects/personal/pichat-reference/pichat,
 * as RUNBOOK.md's "PiChat reference" keeps it; default out: build/visual).
 */
import { spawn, spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { homedir } from 'node:os'
import { extname, join, resolve } from 'node:path'
import { createInterface } from 'node:readline'
import { pathToFileURL } from 'node:url'
import { startFirefox } from './firefox.mjs'
import { decodePng, diffImages, encodePng } from './png.mjs'

const here = new URL('.', import.meta.url).pathname
const appDir = resolve(here, '../..')
const assets = join(appDir, 'assets')
const args = process.argv.slice(2)
/** @param {string} flag */
const option = (flag) => {
  const at = args.indexOf(flag)
  return at === -1 ? undefined : args[at + 1]
}
const reference = resolve(
  option('--reference') ??
    process.env.PICHAT_REFERENCE ??
    join(homedir(), 'Projects/personal/pichat-reference/pichat'),
)
const out = resolve(option('--out') ?? join(appDir, 'build/visual'))

/** @param {string} line */
const say = (line) => process.stdout.write(`${line}\n`)

const TYPES = /** @type {Record<string, string>} */ ({
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2',
  '.png': 'image/png',
})

/**
 * A static server over named roots; the longest matching prefix wins.
 *
 * @param {Record<string, string>} roots url prefix → folder
 * @param {Record<string, string>} documents exact path → body
 * @returns {Promise<{ origin: string, close: () => void }>}
 */
const serve = async (roots, documents) => {
  const server = createServer(async (req, res) => {
    const path = decodeURIComponent(new URL(req.url ?? '/', 'http://x').pathname)
    if (path in documents) {
      res.writeHead(200, { 'content-type': TYPES[extname(path)] ?? 'text/plain' })
      res.end(documents[path])
      return
    }
    const prefix = Object.keys(roots)
      .filter((each) => path.startsWith(each))
      .sort((a, b) => b.length - a.length)[0]
    if (prefix === undefined) return void res.writeHead(404).end()
    const root = /** @type {string} */ (roots[prefix])
    const asked = path.slice(prefix.length)
    const file = join(root, asked === '' || asked.endsWith('/') ? `${asked}index.html` : asked)
    if (!file.startsWith(root)) return void res.writeHead(403).end()
    try {
      const body = await readFile(file)
      res.writeHead(200, { 'content-type': TYPES[extname(file)] ?? 'application/octet-stream' })
      res.end(body)
    } catch {
      res.writeHead(404).end()
    }
  })
  await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)))
  const address = /** @type {import('node:net').AddressInfo} */ (server.address())
  return { origin: `http://127.0.0.1:${address.port}`, close: () => server.close() }
}

/**
 * Starts the scripted bridge and waits for its conversation to finish.
 *
 * @returns {Promise<{ bridge: any, stop: () => void }>}
 */
const startBridge = async () => {
  const child = spawn(
    'pnpm',
    [
      '--silent',
      'exec',
      'tsx',
      'test/support/scripted-bridge-cli.ts',
      join(here, 'conversation.json'),
    ],
    { cwd: join(appDir, '../bridge'), stdio: ['pipe', 'pipe', 'inherit'] },
  )
  const line = await new Promise((done, fail) => {
    createInterface({ input: child.stdout }).once('line', done)
    child.once('exit', (code) => fail(new Error(`the scripted bridge exited ${code}`)))
  })
  return { bridge: JSON.parse(String(line)), stop: () => child.stdin.end() }
}

/**
 * What pi-serve would have answered for the chat, by pi-serve's own mapping.
 *
 * @param {any} bridge the scripted bridge's report
 */
const pichatCase = async (bridge) => {
  const { wireMessage, thinkingLevelsOf, usageOf } = await import(
    pathToFileURL(join(reference, 'src/pi-sessions.mjs')).href
  )
  const model = bridge.state.model
  return {
    workspaces: [bridge.project],
    defaultPath: bridge.project,
    home: null,
    out: {},
    voice: { cli: false, model: false, ready: false, settingUp: false, log: [] },
    recents: bridge.sessions.map(({ id, title, modified, cwd }) => ({ id, title, modified, cwd })),
    sessionId: bridge.sessionId,
    cwd: bridge.project,
    usage: usageOf(bridge.stats, bridge.stats.contextUsage),
    snapshot: {
      type: 'snapshot',
      running: false,
      messages: bridge.messages.flatMap((message) => wireMessage(message) ?? []),
      // pi-serve's modelInfo, which pi-sessions.mjs keeps private, field for field.
      model: {
        provider: String(model.provider ?? ''),
        id: String(model.id ?? ''),
        name: String(model.name ?? model.id ?? ''),
        input: Array.isArray(model.input) ? model.input.map(String) : [],
        thinkingLevels: thinkingLevelsOf(model),
      },
      title: typeof bridge.state.sessionName === 'string' ? bridge.state.sessionName : null,
      thinking: typeof bridge.state.thinkingLevel === 'string' ? bridge.state.thinkingLevel : 'off',
    },
  }
}

/** The Java shell's `shellBridge`, as the page needs it with a stored pairing. */
const shellStub = (/** @type {{ secret: string, url: string }} */ pairing) => `() => {
  if (location.protocol !== 'http:') return
  localStorage.setItem('pirc.bridge', ${JSON.stringify(pairing.url)})
  window.shellBridge = {
    getSecret: () => ${JSON.stringify(pairing.secret)},
    putSecret: () => {},
    deviceName: () => 'visual check',
    log: (line) => console.info('shell: ' + line),
    linkListenerReady: () => {},
    ready: () => {},
  }
}`

const main = async () => {
  if (!existsSync(join(reference, 'public/render.js')) || !existsSync(join(reference, 'src'))) {
    throw new Error(
      `no PiChat checkout with public/ and src/ at ${reference}; see RUNBOOK.md, "PiChat reference"`,
    )
  }
  const built = spawnSync('bash', [join(appDir, 'tools/build-client.sh')], { stdio: 'inherit' })
  if (built.status !== 0) throw new Error('building the client failed')
  await mkdir(out, { recursive: true })

  const { bridge, stop } = await startBridge()
  const app = await serve({ '/': assets }, {})
  const pichat = await serve(
    { '/pichat/': join(reference, 'public'), '/visual/': here },
    { '/case.json': JSON.stringify(await pichatCase(bridge)) },
  )
  const firefox = await startFirefox()
  try {
    say(`firefox ${firefox.version}; PiChat at ${reference}`)

    await firefox.open(`${pichat.origin}/visual/pichat-chat.html`)
    const rows = Number(
      await firefox.evaluate(`new Promise((done) => {
        const tick = () => document.body.dataset.rows ? done(document.body.dataset.rows) : setTimeout(tick, 50)
        tick()
      })`),
    )
    await firefox.settle()
    await firefox.shoot(join(out, 'pichat.png'))

    await firefox.preload(shellStub({ secret: bridge.secret, url: bridge.url }))
    await firefox.open(`${app.origin}/`)
    await firefox.evaluate(`new Promise((done, fail) => {
      const limit = Date.now() + 20000
      const ready = () => typeof window.consumeNav === 'function'
        ? window.consumeNav('newest')
        : Date.now() > limit ? fail(new Error('shell.js never defined consumeNav')) : setTimeout(ready, 50)
      ready()
      const tick = () => {
        const shown = document.querySelector('.chat .transcript')
        if (shown && shown.children.length === ${rows} && !document.querySelector('.chat[hidden]')) return done(true)
        if (Date.now() > limit) return fail(new Error('the chat did not open with ${rows} rows'))
        setTimeout(tick, 50)
      }
      tick()
    })`)
    await firefox.settle()
    await firefox.shoot(join(out, 'pirc.png'))

    const expected = decodePng(await readFile(join(out, 'pichat.png')))
    const actual = decodePng(await readFile(join(out, 'pirc.png')))
    const { differing, total, diff } = diffImages(expected, actual)
    await writeFile(join(out, 'diff.png'), encodePng(diff))
    const problems = firefox.consoleLines.filter((line) => /^error|boot failed/.test(line))
    for (const line of firefox.consoleLines) say(`  page ${line}`)
    say(`${rows} transcript rows; ${differing} of ${total} pixels differ; shots in ${out}`)
    if (differing > 0 || problems.length > 0) process.exitCode = 1
  } catch (error) {
    for (const line of firefox.consoleLines) say(`  page ${line}`)
    throw error
  } finally {
    await firefox.close()
    app.close()
    pichat.close()
    stop()
  }
}

main().catch((error) => {
  process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`)
  process.exitCode = 1
})
