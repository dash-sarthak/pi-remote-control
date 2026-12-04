import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { commandAction, createBashEditGuard } from '../src/edit-bash-guard.mjs'

/** lookup() standing in for the filesystem: these paths exist as files. */
const files = ['f.txt', 'log.txt', 'app.js', 'id_rsa']
/** @param {string} path */
const file = (path) => (files.includes(path) ? 'file' : undefined)

describe('the bash edit guard', () => {
  it('allows commands that do not write into existing files', () => {
    for (const command of [
      'sed -n 1p f.txt',
      'sed s/a/b/ f.txt > other.txt',
      'echo hi > new.txt',
      'node gen.js > out.log 2> err.log',
      'echo "a > b"',
      "git commit -m 'msg > file'",
      'ls 2>/dev/null',
      'git status',
      'just fmt',
      'just check',
      'mv a.txt b.txt',
      'cp src/a.txt new-dir/a.txt',
      'curl -s -o new.bin https://example.com',
      'cat f.txt | grep x',
      'rm -f old.txt',
      'touch f.txt',
      'node -e "console.log(1)"',
    ]) {
      assert.equal(commandAction(command, file), 'allow', command)
    }
  })

  it('blocks in-place editors, patch appliers and interactive editors', () => {
    for (const command of [
      'sed -i s/a/b/ f.txt',
      'sed -in s/a/b/ f.txt',
      'sed --in-place s/a/b/ f.txt',
      "perl -pi -e 's/a/b/' f.txt",
      'ruby -i -pe nil f.txt',
      'patch -p1 < fix.diff',
      'git apply fix.diff',
      'apply_patch <<EOF',
      'vim f.txt',
      'nano notes.md',
    ]) {
      assert.notEqual(commandAction(command, file), 'allow', command)
    }
  })

  it('blocks redirection, tee, dd, cp and mv onto an existing file', () => {
    for (const command of [
      'echo x > f.txt',
      'echo x >> f.txt',
      'echo x > f.txt 2>&1',
      'tee f.txt',
      'echo x | tee -a log.txt',
      'dd if=a of=f.txt',
      'cp a.txt f.txt',
      'mv a.txt f.txt',
      'truncate -s 0 f.txt',
    ]) {
      const action = commandAction(command, file)
      assert.notEqual(action, 'allow', command)
    }
  })

  it('allows cp and mv into an existing directory but not onto a file inside it', () => {
    const files = ['build/app.js']
    /** @param {string} path */
    const dir = (path) => (path === 'build' ? 'dir' : files.includes(path) ? 'file' : undefined)
    assert.equal(commandAction('cp a.txt build', dir), 'allow')
    assert.notEqual(commandAction('cp a.txt build/app.js', dir), 'allow')
  })

  it('blocks writes inside command chains but reads pipes freely', () => {
    assert.notEqual(commandAction('node a.js && sed -i s/1/2/ f.txt', file), 'allow')
    assert.equal(commandAction('cat f.txt | sed s/1/2/ > new.txt', file), 'allow')
  })

  it('the factory turns blocked bash calls into refusals that teach the edit tool', async () => {
    /** @type {Map<string, any>} */
    const handlers = new Map()
    createBashEditGuard()({
      /** @param {string} name @param {Function} handler */
      on: (name, handler) => handlers.set(name, handler),
    })
    const blocked = await handlers.get('tool_call')(
      { toolName: 'bash', toolCallId: 'b1', input: { command: 'sed -i s/1/2/ f.txt' } },
      { cwd: '/tmp' },
    )
    assert.match(/** @type {{ reason: string }} */ (blocked).reason, /edit/)
    const allowed = await handlers.get('tool_call')(
      { toolName: 'bash', toolCallId: 'b2', input: { command: 'sed -n 1p f.txt' } },
      { cwd: '/tmp' },
    )
    assert.equal(allowed, undefined)
    const other = await handlers.get('tool_call')(
      { toolName: 'read', toolCallId: 'b3', input: { path: 'f.txt' } },
      { cwd: '/tmp' },
    )
    assert.equal(other, undefined)
  })
})
