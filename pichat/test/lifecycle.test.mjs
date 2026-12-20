import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, describe, it } from 'node:test'

const root = new URL('..', import.meta.url).pathname
const daemon = join(root, 'tools/pi-serve-daemon')
/** @type {string[]} */
const dirs = []

after(() => Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true }))))

/** @param {number} ms */
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

/**
 * Builds a fake `node` shim: `-e` health probes exit with `health`; a server
 * start is recorded to $PICHAT_FAKE_STARTS and exits 3, so the daemon must
 * restart it.
 *
 * @param {string} dir scratch root for the shim's bin dir
 * @param {number} health exit code for `node -e` health probes
 * @returns {Promise<string>} the dir to prepend to PATH
 */
async function fakeNode(dir, health) {
  const bin = join(dir, 'bin')
  await mkdir(bin, { recursive: true })
  const shim = join(bin, 'node')
  await writeFile(
    shim,
    `#!/data/data/com.termux/files/usr/bin/bash
if [ "$1" = "-e" ]; then
  exit ${health}
fi
echo "started $*" >> "$PICHAT_FAKE_STARTS"
exit 3
`,
  )
  await chmod(shim, 0o755)
  return bin
}

/**
 * Spawns the supervisor against the fake node, short-cycling its backoff.
 *
 * @param {string} bin PATH prefix with the fake node
 * @param {string} dir scratch root acting as the pichat repo
 * @param {Record<string, string>} extra env passed through to the daemon
 */
function runDaemon(bin, dir, extra) {
  const child = spawn('bash', [daemon], {
    cwd: dir,
    env: {
      ...process.env,
      PATH: `${bin}:${process.env.PATH}`,
      PICHAT_ROOT: dir,
      PICHAT_BACKOFF: '0.2',
      ...extra,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  /** @type {Buffer[]} */
  const chunks = []
  child.stdout.on('data', (chunk) => chunks.push(chunk))
  return { child, out: () => Buffer.concat(chunks).toString() }
}

/** @param {string} dir */
async function startsLog(dir) {
  const text = await readFile(join(dir, 'starts.log'), 'utf8').catch(() => '')
  return text.split('\n').filter(Boolean).length
}

describe('the pi-serve supervisor', () => {
  it('restarts the server when it dies', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'pichat-supervisor-'))
    dirs.push(dir)
    const bin = await fakeNode(dir, 1)
    const { child, out } = runDaemon(bin, dir, {
      PICHAT_FAKE_STARTS: join(dir, 'starts.log'),
    })
    await sleep(1200)
    child.kill('SIGKILL')
    assert.ok((await startsLog(dir)) >= 2, 'the fake server must be started at least twice')
    assert.match(out(), /starting pi-serve/)
    assert.match(out(), /pi-serve exited \(3\); restarting in 0\.2s/)
  })

  it('rotates a bloated serve log before starting the server', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'pichat-supervisor-'))
    dirs.push(dir)
    const bin = await fakeNode(dir, 1)
    await mkdir(join(dir, 'build'), { recursive: true })
    await writeFile(join(dir, 'build/serve.log'), 'x'.repeat(2048))
    const { child } = runDaemon(bin, dir, { PICHAT_LOG_MAX: '1024' })
    await sleep(600)
    child.kill('SIGKILL')
    await assert.doesNotReject(readFile(join(dir, 'build/serve.log.1')))
  })

  it('waits without starting a second server while pi-serve is healthy', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'pichat-supervisor-'))
    dirs.push(dir)
    const bin = await fakeNode(dir, 0)
    const { child, out } = runDaemon(bin, dir, {
      PICHAT_FAKE_STARTS: join(dir, 'starts.log'),
    })
    await sleep(800)
    child.kill('SIGKILL')
    assert.equal(await startsLog(dir), 0)
    assert.match(out(), /already healthy/)
  })
})

describe('the boot script', () => {
  const boot = async () => readFile(join(root, 'tools/start-pichat'), 'utf8')

  it('is a no-op while the supervisor or a server is already running', async () => {
    const text = await boot()
    assert.ok(text.includes("pgrep -f '^bash .*tools/pi-serve-daemon'"))
    assert.match(text, /tools\/pi-serve-pid/)
  })

  it('holds a wake lock so Android cannot reap the server at boot', async () => {
    assert.match(await boot(), /termux-wake-lock/)
  })

  it('starts the supervisor fully detached from the boot shell', async () => {
    const text = await boot()
    assert.match(text, /setsid nohup bash/)
    assert.match(text, /tools\/pi-serve-daemon/)
    assert.match(text, /<\/dev\/null &/)
  })

  it('rotates old supervisor logs', async () => {
    assert.match(await boot(), /\$D\.\$\(\(i \+ 1\)\)/)
  })
})

describe('finding the sealed server', () => {
  /**
   * Run tools/pi-serve-pid against a root holding `pid` in its pidfile.
   *
   * @param {number | null} pid
   * @returns {Promise<{ code: number | null, out: string }>}
   */
  const find = async (pid) => {
    const dir = await mkdtemp(join(tmpdir(), 'pichat-pid-'))
    await mkdir(join(dir, 'build'))
    if (pid !== null) await writeFile(join(dir, 'build/pi-serve.pid'), `${pid}\n`)
    const proc = spawn('bash', [join(root, 'tools/pi-serve-pid')], {
      env: { ...process.env, PICHAT_ROOT: dir },
    })
    let out = ''
    proc.stdout.on('data', (chunk) => (out += chunk))
    const code = await new Promise((resolve) => proc.on('close', resolve))
    await rm(dir, { recursive: true, force: true })
    return { code, out: out.trim() }
  }

  /** @param {boolean} seal */
  const startChild = (seal) =>
    new Promise((resolve) => {
      const script = [
        seal
          ? `(await import(${JSON.stringify(new URL('../src/nodump.mjs', import.meta.url).href)})).sealProcess()`
          : '',
        'process.stdout.write(String(process.pid) + "\\n")',
        'setInterval(() => {}, 1000)',
      ].join(';')
      const proc = spawn(process.execPath, ['--input-type=module', '-e', script])
      proc.stdout.once('data', (chunk) =>
        resolve({ pid: Number(String(chunk).trim()), stop: () => proc.kill() }),
      )
    })

  it('finds the server by its pidfile: a sealed process is hidden from pgrep', async () => {
    const { pid, stop } = /** @type {{ pid: number, stop: () => void }} */ (await startChild(true))
    try {
      assert.deepEqual(await find(pid), { code: 0, out: String(pid) })
    } finally {
      stop()
    }
  })

  it('never takes a reused pid for the server: an unsealed process is someone else', async () => {
    const { pid, stop } = /** @type {{ pid: number, stop: () => void }} */ (await startChild(false))
    try {
      assert.equal((await find(pid)).code, 1)
    } finally {
      stop()
    }
  })

  it('finds nothing without a pidfile or with a dead pid', async () => {
    assert.equal((await find(null)).code, 1)
    assert.equal((await find(2 ** 22 + 7)).code, 1)
  })

  it('writes the pidfile from the server itself, and removes it as it exits', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'pichat-pidfile-'))
    const file = join(dir, 'pi-serve.pid')
    const script = `(await import(${JSON.stringify(new URL('../src/pidfile.mjs', import.meta.url).href)})).recordPid(${JSON.stringify(file)}); process.stdout.write('up\\n'); setInterval(() => {}, 1000)`
    const proc = spawn(process.execPath, ['--input-type=module', '-e', script])
    const started = await new Promise((resolve) => {
      proc.stdout.once('data', () => resolve(true))
      proc.once('close', () => resolve(false))
    })
    assert.ok(started, 'the server process must come up')
    assert.equal((await readFile(file, 'utf8')).trim(), String(proc.pid))
    proc.kill('SIGTERM')
    await new Promise((resolve) => proc.on('close', resolve))
    await assert.rejects(readFile(file, 'utf8'))
    await rm(dir, { recursive: true, force: true })
  })
})

describe('the shell helpers', () => {
  it('stop and report the server through its pidfile', async () => {
    const helpers = await readFile(join(root, 'tools/pi-serve-helpers.sh'), 'utf8')
    assert.match(helpers, /tools\/pi-serve-pid/)
  })

  it('exposes start, status, log and stop', async () => {
    const helpers = await readFile(join(root, 'tools/pi-serve-helpers.sh'), 'utf8')
    for (const name of ['pi-serve-start', 'pi-serve-status', 'pi-serve-log', 'pi-serve-stop']) {
      assert.match(helpers, new RegExp(`^${name}\\(\\) \\{`, 'm'), `${name} must be defined`)
    }
  })
})

describe('the restart recipe', () => {
  it('stops the supervisor before the server so they cannot fight', async () => {
    const justfile = await readFile(join(root, 'Justfile'), 'utf8')
    const start = justfile.search(/\nrestart:/)
    assert.ok(start >= 0, 'a restart recipe must exist')
    const end = justfile.indexOf('\nvisual-serve:', start)
    const restart = justfile.slice(start, end)
    assert.match(restart, /tools\/pi-serve-pid/, 'restart finds the sealed server by its pidfile')
    const stop = restart.indexOf("pkill -f '^bash .*tools/pi-serve-daemon'")
    assert.ok(stop >= 0, 'restart must stop the supervisor first')
    const supervised = restart.indexOf('tools/pi-serve-daemon')
    assert.ok(supervised > stop, 'restart must start the supervisor after stopping it')
    assert.match(restart, /setsid nohup/)
  })
})

describe('process patterns', () => {
  const patterns = async () => {
    const sources = await Promise.all(
      ['Justfile', 'tools/pi-serve-helpers.sh', 'tools/start-pichat'].map((path) =>
        readFile(join(root, path), 'utf8'),
      ),
    )
    return [...sources.join('\n').matchAll(/(?:pgrep|pkill) -f '([^']+)'/g)].map(
      (match) => new RegExp(match[1] ?? ''),
    )
  }

  it('find the server or the supervisor as each is really launched', async () => {
    const launched = [
      'node src/main.mjs',
      'bash tools/pi-serve-daemon',
      'bash /data/data/com.termux/files/home/projects/pichat/tools/pi-serve-daemon',
    ]
    for (const pattern of await patterns()) {
      assert.ok(
        launched.some((line) => pattern.test(line)),
        `${pattern} matches no launched process`,
      )
    }
  })

  it('never match a shell whose command line merely mentions them', async () => {
    const bystanders = [
      "bash -c 'kill $(pgrep -f node src/main.mjs)'",
      "/usr/bin/bash -c rg 'pi-serve-daemon' tools",
      'vim tools/pi-serve-daemon',
    ]
    for (const pattern of await patterns()) {
      for (const line of bystanders) assert.ok(!pattern.test(line), `${pattern} matches ${line}`)
    }
  })
})
