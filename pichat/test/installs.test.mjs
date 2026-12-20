import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { INSTALL_HEADLINES, installCard } from '../public/installs.js'
import {
  createInstallDecisions,
  createInstallGuard,
  createInstallTool,
  installKind,
  readPlan,
} from '../src/installs.mjs'

/** A minimal stand-in for the TypeBox module. */
const type = {
  /** @param {Record<string, unknown>} properties */
  Object: (properties) => ({ type: 'object', properties }),
  /** @param {Record<string, unknown>} [opts] */
  String: (opts) => ({ type: 'string', ...opts }),
}

/** What `apt-get -s install poppler` printed on this phone, 2026-12-05. */
const POPPLER_PLAN = `NOTE: This is only a simulation!
Reading package lists...
The following NEW packages will be installed:
  gnupg gpgme gpgmepp libksba pinentry poppler
0 upgraded, 6 newly installed, 0 to remove and 21 not upgraded.
Inst libksba (1.9.1 termux-main stable:stable [aarch64])
Inst pinentry (1.3.3 termux-main stable:stable [aarch64])
Inst gnupg (2.5.24 termux-main stable:stable [aarch64])
Inst gpgme (2.3.1 termux-main stable:stable [aarch64])
Inst gpgmepp (2.2.0 termux-main stable:stable [aarch64])
Inst poppler (26.11.0 termux-main stable:stable [aarch64])
Conf libksba (1.9.1 termux-main stable:stable [aarch64])
Conf poppler (26.11.0 termux-main stable:stable [aarch64])
`

/** A plan that would upgrade an installed library and remove another. */
const UPGRADING_PLAN = `Inst openssl [3.5.1] (3.6.0 termux-main stable:stable [aarch64])
Remv libold [1.0]
Inst poppler (26.11.0 termux-main stable:stable [aarch64])
`

describe('install commands in bash', () => {
  it('leaves commands alone that do not change installed packages', () => {
    for (const command of [
      'pkg list-installed',
      'pkg show poppler',
      'pkg info poppler',
      'pkg search pdf',
      'pkg files poppler',
      'pkg update',
      'apt update',
      'apt show poppler',
      'apt-get -s install poppler',
      'apt-get install --simulate poppler',
      'pip list',
      'pip download requests',
      'npm install',
      'npm i left-pad',
      'echo "pkg install poppler"',
      'command -v pdftotext',
      'dpkg -l poppler',
    ]) {
      assert.equal(installKind(command), undefined, command)
    }
  })

  it('finds Termux package installs, however they are spelled or wrapped', () => {
    for (const command of [
      'pkg install poppler',
      'pkg i poppler',
      'pkg add poppler',
      'pkg --check-mirror install poppler',
      'pkg reinstall poppler',
      'pkg install -y poppler',
      'apt install poppler',
      'apt-get install -y poppler',
      'apt-get -y install poppler',
      'yes | pkg install poppler',
      'sudo apt install poppler',
      'cd ~ && pkg install poppler',
      'DEBIAN_FRONTEND=noninteractive apt-get install poppler',
      "bash -c 'pkg install poppler'",
      'dpkg -i poppler.deb',
    ]) {
      assert.equal(installKind(command), 'install', command)
    }
  })

  it('finds upgrades and removals of Termux packages', () => {
    for (const command of [
      'pkg upgrade',
      'pkg up',
      'apt upgrade',
      'apt full-upgrade -y',
      'apt-get dist-upgrade',
      'pkg uninstall poppler',
      'pkg remove poppler',
      'apt remove poppler',
      'apt-get purge poppler',
      'apt autoremove',
      'dpkg -r poppler',
    ]) {
      assert.equal(installKind(command), 'system', command)
    }
  })

  it('finds pip installs and global npm installs', () => {
    for (const command of [
      'pip install requests',
      'pip3 install --user requests',
      'python -m pip install requests',
      'python3 -m pip install -U pip',
    ]) {
      assert.equal(installKind(command), 'pip', command)
    }
    for (const command of ['npm install -g typescript', 'npm i --global prettier', 'npm -g i x']) {
      assert.equal(installKind(command), 'npm', command)
    }
  })
})

describe('the install guard', () => {
  /**
   * @param {string} command
   * @returns {Promise<{ block: true, reason: string } | undefined>}
   */
  const guarded = async (command) => {
    /** @type {Function | undefined} */
    let handler
    createInstallGuard()({
      on: (/** @type {string} */ name, /** @type {Function} */ fn) => {
        if (name === 'tool_call') handler = fn
      },
    })
    return handler?.({ toolName: 'bash', input: { command } }, { cwd: '/tmp' })
  }

  it('lets ordinary bash commands run', async () => {
    assert.equal(await guarded('ls -la'), undefined)
    assert.equal(await guarded('pkg list-installed'), undefined)
  })

  it("sends PiChat's own packages to the install tool and everything else to the user's Termux", async () => {
    for (const command of ['pkg install -y poppler', 'pkg install ffmpeg']) {
      const verdict = await guarded(command)
      assert.equal(verdict?.block, true, command)
      assert.match(verdict?.reason ?? '', /install tool/, command)
      assert.match(verdict?.reason ?? '', /poppler/, command)
      assert.match(verdict?.reason ?? '', /Termux/, command)
    }
  })

  it('refuses upgrades, removals, pip and global npm installs with the command for the user', async () => {
    for (const command of ['pkg upgrade', 'pip install requests', 'npm i -g x']) {
      const verdict = await guarded(command)
      assert.equal(verdict?.block, true, command)
      assert.match(verdict?.reason ?? '', /Termux/, command)
    }
  })
})

describe('an apt dry run', () => {
  it('lists the packages it would newly install', () => {
    assert.deepEqual(readPlan(POPPLER_PLAN), {
      install: ['libksba', 'pinentry', 'gnupg', 'gpgme', 'gpgmepp', 'poppler'],
      upgrade: [],
      remove: [],
    })
  })

  it('tells upgrades of installed packages and removals apart from new installs', () => {
    assert.deepEqual(readPlan(UPGRADING_PLAN), {
      install: ['poppler'],
      upgrade: ['openssl'],
      remove: ['libold'],
    })
  })
})

describe('the install tool', () => {
  /**
   * A tool over a fake apt and real decisions, recording every apt call and update.
   *
   * @param {{ plan?: string, planCode?: number, installCode?: number, timeoutMs?: number }} [apt]
   */
  const setup = ({ plan = POPPLER_PLAN, planCode = 0, installCode = 0, timeoutMs } = {}) => {
    /** @type {string[][]} */
    const calls = []
    /** @type {string[]} */
    const updates = []
    const decisions = createInstallDecisions({ timeoutMs: timeoutMs ?? 2000 })
    const tool = createInstallTool({
      type,
      decisions,
      apt: async (args) => {
        calls.push(args)
        if (args.includes('-s')) return { code: planCode, output: plan }
        if (args[0] === 'install') return { code: installCode, output: 'E: download failed' }
        return { code: 0, output: '' }
      },
    })
    /**
     * @param {Record<string, unknown>} params
     * @param {AbortSignal} [signal]
     */
    const run = (params, signal) =>
      tool.execute('call-1', params, signal, (/** @type {any} */ partial) => {
        updates.push(partial.content[0].text)
      })
    return { tool, calls, updates, decisions, run }
  }

  /** @param {{ content: Array<{ text: string }> }} result */
  const textOf = (result) => result.content.map((part) => part.text).join('\n')

  it('is called install and takes the packages as one flat string', () => {
    const { tool } = setup()
    assert.equal(tool.name, 'install')
    assert.match(tool.description, /no need to check/i)
    const schema = /** @type {{ properties: Record<string, unknown> }} */ (tool.parameters)
    assert.deepEqual(Object.keys(schema.properties), ['packages'])
  })

  it('refuses package names apt would read as options or paths, without running apt', async () => {
    const { calls, run } = setup()
    for (const packages of ['-o Dpkg::x', '../evil.deb', 'poppler;rm', '']) {
      const result = await run({ packages })
      assert.equal(result.isError, true, packages)
    }
    assert.deepEqual(calls, [])
  })

  it("refuses packages that are not on PiChat's own list, without running apt or asking", async () => {
    const { calls, updates, run } = setup()
    for (const packages of ['ffmpeg', 'poppler ffmpeg']) {
      const done = await run({ packages })
      assert.equal(done.isError, true, packages)
      assert.match(textOf(done), /ffmpeg/)
      assert.match(textOf(done), /Termux/)
    }
    assert.deepEqual(calls, [])
    assert.deepEqual(updates, [])
  })

  it('refreshes the package lists, dry-runs, waits for Install, then installs the same packages', async () => {
    const { calls, updates, decisions, run } = setup()
    const result = run({ packages: 'poppler' })
    await waitFor(() => updates.some((text) => text.startsWith(INSTALL_HEADLINES.asking)))
    assert.match(
      updates.at(-1) ?? '',
      /New packages: libksba, pinentry, gnupg, gpgme, gpgmepp, poppler/,
    )
    assert.equal(decisions.answer('call-1', true), true)
    const done = await result
    assert.equal(done.isError, undefined)
    assert.ok(textOf(done).startsWith(INSTALL_HEADLINES.installed))
    assert.match(textOf(done), /attach/)
    assert.deepEqual(calls, [
      ['update', '-q'],
      ['install', '-s', 'poppler'],
      ['install', '-y', '-q', 'poppler'],
    ])
  })

  it('installs nothing when the user taps Not now, and says not to ask again', async () => {
    const { calls, updates, decisions, run } = setup()
    const result = run({ packages: 'poppler' })
    await waitFor(() => updates.some((text) => text.startsWith(INSTALL_HEADLINES.asking)))
    decisions.answer('call-1', false)
    const done = await result
    assert.ok(textOf(done).startsWith(INSTALL_HEADLINES.declined))
    assert.match(textOf(done), /not ask again/i)
    assert.equal(calls.filter((args) => args.includes('-y')).length, 0)
  })

  it('does not ask when everything is already installed', async () => {
    const { updates, run } = setup({ plan: '0 upgraded, 0 newly installed, 0 to remove' })
    const done = await run({ packages: 'poppler' })
    assert.ok(textOf(done).startsWith(INSTALL_HEADLINES.present))
    assert.ok(!updates.some((text) => text.startsWith(INSTALL_HEADLINES.asking)))
  })

  it('refuses without asking when the dry run would upgrade or remove installed packages', async () => {
    const { updates, run } = setup({ plan: UPGRADING_PLAN })
    const done = await run({ packages: 'poppler' })
    assert.equal(done.isError, true)
    assert.match(textOf(done), /openssl/)
    assert.match(textOf(done), /libold/)
    assert.match(textOf(done), /pkg upgrade/)
    assert.ok(!updates.some((text) => text.startsWith(INSTALL_HEADLINES.asking)))
  })

  it('reports what apt said when the dry run fails', async () => {
    const { run } = setup({ plan: 'E: Unable to locate package poppler', planCode: 100 })
    const done = await run({ packages: 'poppler' })
    assert.equal(done.isError, true)
    assert.match(textOf(done), /Unable to locate package poppler/)
  })

  it('reports a failed install with what apt said', async () => {
    const { decisions, updates, run } = setup({ installCode: 100 })
    const result = run({ packages: 'poppler' })
    await waitFor(() => updates.some((text) => text.startsWith(INSTALL_HEADLINES.asking)))
    decisions.answer('call-1', true)
    const done = await result
    assert.equal(done.isError, true)
    assert.match(textOf(done), /download failed/)
  })

  it('gives up without installing when Stop is pressed or nobody answers', async () => {
    const stopped = setup()
    const controller = new AbortController()
    const result = stopped.run({ packages: 'poppler' }, controller.signal)
    await waitFor(() => stopped.updates.some((text) => text.startsWith(INSTALL_HEADLINES.asking)))
    controller.abort()
    assert.ok(textOf(await result).startsWith(INSTALL_HEADLINES.unanswered))
    const ignored = setup({ timeoutMs: 5 })
    const late = await ignored.run({ packages: 'poppler' })
    assert.ok(textOf(late).startsWith(INSTALL_HEADLINES.unanswered))
    assert.equal(ignored.decisions.answer('call-1', true), false)
    assert.equal(ignored.calls.filter((args) => args.includes('-y')).length, 0)
  })
})

describe('install decisions', () => {
  it('answers false when no install is waiting for that call', () => {
    assert.equal(createInstallDecisions().answer('ghost', true), false)
  })
})

describe('the install card', () => {
  /**
   * @param {Partial<import('../public/conversation.js').ToolBlock>} tool
   * @returns {import('../public/conversation.js').ToolBlock}
   */
  const block = (tool) => ({
    type: 'tool',
    id: 'call-1',
    name: 'install',
    args: { packages: 'poppler' },
    status: 'running',
    output: '',
    durationMs: null,
    ...tool,
  })

  it("says what the package is for, from PiChat's own list", () => {
    const card = installCard(block({}))
    assert.deepEqual(card.packages, ['poppler'])
    assert.match(card.purpose, /PDF/)
    assert.equal(card.phase, 'checking')
  })

  it('offers the buttons while the tool waits, with the extra packages it would bring', () => {
    const card = installCard(
      block({ output: `${INSTALL_HEADLINES.asking}\nNew packages: gnupg, poppler` }),
    )
    assert.equal(card.phase, 'asking')
    assert.deepEqual(card.extra, ['gnupg'])
    assert.deepEqual(card.added, ['gnupg', 'poppler'])
  })

  it('reads each outcome from the result', () => {
    const done = (/** @type {string} */ output, isError = false) =>
      installCard(block({ status: isError ? 'error' : 'done', output })).phase
    assert.equal(done(`${INSTALL_HEADLINES.installed}\nNew packages: poppler`), 'installed')
    assert.equal(done(INSTALL_HEADLINES.present), 'present')
    assert.equal(done(`${INSTALL_HEADLINES.declined}\nDo not ask again`), 'declined')
    assert.equal(done(`${INSTALL_HEADLINES.unanswered}\nStopped.`), 'unanswered')
    assert.equal(done(`${INSTALL_HEADLINES.failed}\nE: download failed`, true), 'failed')
  })

  it('shows the reason a failed install gives', () => {
    const card = installCard(
      block({ status: 'error', output: `${INSTALL_HEADLINES.failed}\nE: download failed` }),
    )
    assert.equal(card.detail, 'E: download failed')
  })
})

/**
 * Resolve once `check` holds, polling the event loop.
 *
 * @param {() => boolean} check
 */
const waitFor = async (check) => {
  for (let i = 0; i < 200 && !check(); i++) await new Promise((r) => setTimeout(r, 1))
  assert.ok(check(), 'condition never held')
}
