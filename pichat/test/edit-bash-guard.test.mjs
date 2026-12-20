import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { commandAction, createBashEditGuard, pathKind } from '../src/edit-bash-guard.mjs'

/** lookup() standing in for the filesystem: these paths exist as files. */
const files = ['f.txt', 'log.txt', 'app.js', 'id_rsa', 'src/main.mjs']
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

  it('blocks an in-place edit on any line of a multi-line command', () => {
    assert.notEqual(commandAction("cd .\nsed -i 's/a/b/' f.txt", file), 'allow')
    assert.notEqual(commandAction('npm test\necho x > f.txt', file), 'allow')
  })

  it('blocks in-place flags with backup suffixes, and awk inplace', () => {
    for (const command of [
      "sed -i.bak 's/a/b/' f.txt",
      "sed -Ei 's/a/b/' f.txt",
      "sed --in-place=.bak 's/a/b/' f.txt",
      "perl -i.bak -pe 's/a/b/' f.txt",
      "gawk -i inplace '{print}' f.txt",
    ]) {
      assert.notEqual(commandAction(command, file), 'allow', command)
    }
  })

  it('does not mistake other flags for -i', () => {
    for (const command of [
      "perl -MList::Util=sum -ne 'print' f.txt",
      'sed -n 5,9p f.txt',
      "awk '{print}' f.txt",
      'ruby -Ilib -e 1',
    ]) {
      assert.equal(commandAction(command, file), 'allow', command)
    }
  })

  it('blocks redirects written without spaces, the clobber redirect and &>', () => {
    for (const command of ['echo x>f.txt', 'echo x >| f.txt', 'make &> log.txt', 'echo x>>f.txt']) {
      assert.notEqual(commandAction(command, file), 'allow', command)
    }
    assert.equal(commandAction('make 2>&1 | tail', file), 'allow')
    assert.equal(commandAction('echo oops >&2', file), 'allow')
  })

  it('blocks edits behind wrappers, assignments, xargs, find -exec, fd -x and subshells', () => {
    for (const command of [
      "env sed -i 's/a/b/' f.txt",
      "LC_ALL=C sed -i 's/a/b/' f.txt",
      "sudo sed -i 's/a/b/' f.txt",
      "timeout 5 sed -i 's/a/b/' f.txt",
      "rg -l foo | xargs -n 1 sed -i 's/a/b/'",
      "find . -name '*.txt' -exec sed -i 's/a/b/' {} +",
      "fd -e txt -x sed -i 's/a/b/'",
      "(sed -i 's/a/b/' f.txt)",
      "{ sed -i 's/a/b/' f.txt; }",
      'echo $(sed -i s/a/b/ f.txt)',
      'sleep 1 & echo x > f.txt',
    ]) {
      assert.notEqual(commandAction(command, file), 'allow', command)
    }
  })

  it('follows cd within the command when judging whether a target exists', () => {
    assert.notEqual(commandAction('cd src && echo x > main.mjs', file), 'allow')
    assert.equal(commandAction('cd build && echo x > f.txt', file), 'allow')
  })

  it('ignores heredoc bodies, judging only the command that owns them', () => {
    assert.equal(commandAction("cat > new.txt <<'EOF'\necho x > f.txt\nEOF", file), 'allow')
    assert.notEqual(commandAction('cat > f.txt <<EOF\nhi\nEOF', file), 'allow')
    assert.notEqual(
      commandAction("cat > new.txt <<'EOF'\nhi\nEOF\nsed -i s/a/b/ f.txt", file),
      'allow',
    )
  })

  it('blocks inline scripts that read a file and write one back', () => {
    for (const command of [
      "python3 - <<'EOF'\np = 'f.txt'\ns = open(p).read()\ns = s.replace('a', 'b')\nopen(p, 'w').write(s)\nEOF",
      'python3 -c "import pathlib; p = pathlib.Path(\'f.txt\'); p.write_text(p.read_text())"',
      'node -e \'const fs = require("fs"); const s = fs.readFileSync("f.txt", "utf8"); fs.writeFileSync("f.txt", s)\'',
    ]) {
      assert.notEqual(commandAction(command, file), 'allow', command)
    }
  })

  it('allows inline scripts that only read, or only write new files', () => {
    for (const command of [
      "node -e \"console.log(require('fs').readFileSync('f.txt', 'utf8'))\"",
      'python3 -c "print(1)"',
      "node --input-type=module -e \"import { writeFile } from 'node:fs/promises'; await writeFile('new.txt', 'x')\"",
      'rg -n "readFileSync|writeFileSync" src && node --test',
    ]) {
      assert.equal(commandAction(command, file), 'allow', command)
    }
  })

  it('judges the command that bash -c runs', () => {
    assert.notEqual(commandAction(`bash -c "sed -i 's/a/b/' f.txt"`, file), 'allow')
    assert.equal(commandAction(`bash -c "sed -n 1p f.txt"`, file), 'allow')
  })

  it('sees edits inside loops and conditionals', () => {
    assert.notEqual(commandAction('for f in a b; do sed -i s/a/b/ $f; done', file), 'allow')
    assert.notEqual(commandAction('if true; then echo x > f.txt; fi', file), 'allow')
  })

  it('treats only regular files outside the temp directory as existing files', () => {
    const cwd = mkdtempSync(join(tmpdir(), 'guard-cwd-'))
    const temp = mkdtempSync(join(tmpdir(), 'guard-temp-'))
    writeFileSync(join(cwd, 'f.txt'), 'x')
    mkdirSync(join(cwd, 'd'))
    writeFileSync(join(temp, 'out.log'), 'x')
    const kind = pathKind(cwd, { home: cwd, temp: [temp] })
    assert.equal(kind('f.txt'), 'file')
    assert.equal(kind('~/f.txt'), 'file')
    assert.equal(kind('d'), 'dir')
    assert.equal(kind('/dev/null'), undefined)
    assert.equal(kind('/dev/stderr'), undefined)
    assert.equal(kind('/proc/self/fd/1'), undefined)
    assert.equal(kind(join(temp, 'out.log')), undefined)
    assert.equal(kind('missing.txt'), undefined)
  })

  it('lets output go to /dev/null', async () => {
    /** @type {Map<string, any>} */
    const handlers = new Map()
    createBashEditGuard()({
      /** @param {string} name @param {Function} handler */
      on: (name, handler) => handlers.set(name, handler),
    })
    for (const command of [
      'command -v rg >/dev/null 2>&1',
      'make &>/dev/null',
      'echo x | tee /dev/stderr',
    ]) {
      const result = await handlers.get('tool_call')(
        { toolName: 'bash', toolCallId: 'b', input: { command } },
        { cwd: tmpdir() },
      )
      assert.equal(result, undefined, command)
    }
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
