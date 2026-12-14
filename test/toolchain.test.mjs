import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { chmod, mkdir, mkdtemp, readFile, readdir, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, it } from 'node:test'

import { seedProfile, settled } from '../tools/visual/ff-shot.mjs'

const justfile = await readFile(new URL('../Justfile', import.meta.url), 'utf8')

/** Extract a recipe body by name; recipe bodies are indented lines.
 * @param {string} name recipe name as written in the Justfile.
 * @returns {string} the recipe's indented body lines. */
const recipe = (name) => {
  const match = justfile.match(new RegExp(`^${name}(?:[ \\t][^:]*)?:\\n((?:[ \\t]+.*\\n?)*)`, 'm'))
  assert.ok(match, `recipe ${name} must exist`)
  return match[1] ?? ''
}

describe('the firefox screenshot recipes', () => {
  it('shoot through the seeded-profile helper, never a bare firefox', () => {
    assert.doesNotMatch(justfile, /firefox --headless/, 'bare firefox must not appear')
    assert.match(recipe('shot'), /tools\/visual\/ff-shot\.mjs/)
    assert.match(recipe('visual'), /tools\/visual\/ff-shot\.mjs/)
  })

  it('seed every firefox profile so glean never initializes telemetry', async () => {
    const dir = await seedProfile() // no arg → fresh temp profile
    assert.match(dir, /ff-shot-/, 'profile dir must be a recognizable fresh temp dir')
    const userJs = await readFile(`${dir}/user.js`, 'utf8')
    for (const pref of [
      'toolkit.telemetry.enabled',
      'toolkit.telemetry.unified',
      'datareporting.policy.dataSubmissionEnabled',
      'datareporting.healthreport.uploadEnabled',
      'telemetry.fog.enable',
    ]) {
      assert.match(
        userJs,
        new RegExp(`user_pref\\("${pref}", false\\);`),
        `${pref} must be disabled`,
      )
    }
  })
})

describe('the firefox screenshot profile', () => {
  it('asks pages for reduced motion so shots never catch an animation midway', async () => {
    const userJs = await readFile(`${await seedProfile()}/user.js`, 'utf8')
    assert.match(userJs, /user_pref\("ui\.prefersReducedMotion", 1\);/)
  })
})

describe('the java tool fetcher', () => {
  /** Every `https://…` URL the fetcher downloads from, paired with the
   * sha256 pins that follow it in the same call.
   * @returns {Promise<{url: string, pins: string[]}[]>} */
  const pinnedFetches = async () => {
    const script = await readFile(new URL('../tools/fetch-java-tools.sh', import.meta.url), 'utf8')
    return [...script.matchAll(/^fetch\w* \\\n((?:[ \t]+.*\n?)*)/gm)].map(([, call = '']) => ({
      url: call.match(/https:\/\/\S+/)?.[0] ?? '',
      pins: call.match(/\b[0-9a-f]{64}\b/g) ?? [],
    }))
  }

  it('pins every download by an https url and a sha256', async () => {
    const fetches = await pinnedFetches()
    assert.ok(fetches.length > 0)
    for (const { url, pins } of fetches) {
      assert.match(url, /^https:\/\//, 'every fetch needs an https url')
      assert.ok(pins.length > 0, `${url} must carry a sha256 pin`)
    }
  })

  it('fetches r8 for dexing from google maven', async () => {
    const urls = (await pinnedFetches()).map(({ url }) => url)
    assert.ok(
      urls.some((url) =>
        /^https:\/\/dl\.google\.com\/android\/maven2\/com\/android\/tools\/r8\/.+\.jar$/.test(url),
      ),
    )
  })

  it('takes android.jar from the first-party sdk platform, pinning archive and jar', async () => {
    const platform = (await pinnedFetches()).find(({ url }) =>
      /^https:\/\/dl\.google\.com\/android\/repository\/platform-\d+.*\.zip$/.test(url),
    )
    assert.ok(platform, 'android.jar must come from a dl.google.com platform archive')
    assert.equal(platform.pins.length, 2, 'pin both the archive and the extracted android.jar')
  })
})

describe('the artifact vendor fetcher', () => {
  /** Every `https://…` URL the fetcher downloads from, paired with the
   * sha256 pins that follow it in the same call.
   * @returns {Promise<{url: string, pins: string[]}[]>} */
  const pinnedFetches = async () => {
    const script = await readFile(
      new URL('../tools/fetch-artifact-vendor.sh', import.meta.url),
      'utf8',
    )
    return [...script.matchAll(/^fetch_pinned \\\n((?:[ \t]+.*\n?)*)/gm)].map(([, call = '']) => ({
      url: call.match(/https:\/\/\S+/)?.[0]?.replace(/"$/, '') ?? '',
      pins: call.match(/\b[0-9a-f]{64}\b/g) ?? [],
    }))
  }

  it('pins every download by an https url and a sha256', async () => {
    const fetches = await pinnedFetches()
    assert.equal(fetches.length, 3, 'react, react-dom and babel-standalone')
    for (const { url, pins } of fetches) {
      assert.match(url, /^https:\/\//, 'every fetch needs an https url')
      assert.equal(pins.length, 1, `${url} must carry a sha256 pin`)
    }
  })

  it('vendors the umd react builds and babel standalone from the npm cdn', async () => {
    const urls = (await pinnedFetches()).map(({ url }) => url)
    assert.ok(
      urls.some((url) =>
        /^https:\/\/cdn\.jsdelivr\.net\/npm\/react@18\..+\/umd\/react\.production\.min\.js$/.test(
          url,
        ),
      ),
      'react umd',
    )
    assert.ok(
      urls.some((url) =>
        /^https:\/\/cdn\.jsdelivr\.net\/npm\/react-dom@18\..+\/umd\/react-dom\.production\.min\.js$/.test(
          url,
        ),
      ),
      'react-dom umd',
    )
    assert.ok(
      urls.some((url) =>
        /^https:\/\/cdn\.jsdelivr\.net\/npm\/@babel\/standalone@7\..+\/babel\.min\.js$/.test(url),
      ),
      'babel standalone',
    )
  })
})

describe('the sherpa-onnx fetcher', () => {
  const scriptUrl = new URL('../tools/fetch-sherpa.sh', import.meta.url)

  /** Every `https://…` URL the fetcher downloads from, paired with the
   * sha256 pins that follow it in the same call.
   * @returns {Promise<{url: string, pins: string[]}[]>} */
  const pinnedFetches = async () => {
    const script = await readFile(scriptUrl, 'utf8')
    return [...script.matchAll(/^fetch\w* \\\n((?:[ \t]+.*\n?)*)/gm)].map(([, call = '']) => ({
      url: call.match(/https:\/\/\S+/)?.[0] ?? '',
      pins: call.match(/\b[0-9a-f]{64}\b/g) ?? [],
    }))
  }

  it('pins every download by an https url and a sha256', async () => {
    const fetches = await pinnedFetches()
    assert.equal(fetches.length, 5, 'the libs, then encoder, decoder, joiner and tokens')
    for (const { url, pins } of fetches) {
      assert.match(url, /^https:\/\//, 'every fetch needs an https url')
      assert.equal(pins.length, 1, `${url} must carry exactly one sha256 pin`)
    }
  })

  it('takes the prebuilt termux libraries from the k2-fsa release, not a local build', async () => {
    const urls = (await pinnedFetches()).map(({ url }) => url)
    assert.ok(
      urls.some((url) =>
        /^https:\/\/github\.com\/k2-fsa\/sherpa-onnx\/releases\/download\/v[\d.]+\/sherpa-onnx-v[\d.]+-android-aarch64-termux-shared\.tar\.bz2$/.test(
          url,
        ),
      ),
    )
  })

  it('takes the streaming zipformer english int8 model, all four files from one repo', async () => {
    const urls = (await pinnedFetches()).map(({ url }) => url)
    const repo =
      'https://huggingface.co/csukuangfj/sherpa-onnx-streaming-zipformer-en-2023-06-26/resolve/main/'
    for (const part of ['encoder', 'decoder', 'joiner']) {
      assert.ok(
        urls.includes(`${repo}${part}-epoch-99-avg-1-chunk-16-left-64.int8.onnx`),
        `${part} must come from the pinned model repo`,
      )
    }
    assert.ok(urls.includes(`${repo}tokens.txt`))
  })

  it('refuses a download whose sha256 is wrong and leaves nothing half-installed behind', async () => {
    const work = await mkdtemp(join(tmpdir(), 'fetch-sherpa-'))
    const bin = join(work, 'bin')
    const dest = join(work, 'sherpa-onnx')
    await mkdir(bin)
    // A curl that answers every url with the wrong bytes.
    await writeFile(
      join(bin, 'curl'),
      '#!/data/data/com.termux/files/usr/bin/bash\n' +
        'while [[ $# -gt 0 ]]; do [[ $1 == -o ]] && { echo junk > "$2"; exit 0; }; shift; done\nexit 2\n',
    )
    await chmod(join(bin, 'curl'), 0o755)
    const run = await new Promise((resolve) => {
      execFile(
        'bash',
        [scriptUrl.pathname, dest],
        { env: { ...process.env, PATH: `${bin}:${process.env.PATH}` } },
        (error, _stdout, stderr) => resolve({ code: error?.code ?? 0, stderr }),
      )
    })
    assert.notEqual(run.code, 0)
    assert.match(run.stderr, /sha256 mismatch/)
    /** @param {string} dir @returns {Promise<string[]>} every file under dir */
    const files = async (dir) =>
      (await readdir(dir, { recursive: true, withFileTypes: true }))
        .filter((entry) => entry.isFile())
        .map((entry) => join(entry.parentPath, entry.name))
    assert.deepEqual(await files(dest).catch(() => []), [])
  })
})

describe('the apk build', () => {
  const script = () => readFile(new URL('../tools/build-apk.sh', import.meta.url), 'utf8')

  it('is what the apk recipe runs', () => {
    assert.match(recipe('apk'), /tools\/build-apk\.sh/)
  })

  it('compiles the shell with every lint as an error', async () => {
    assert.match(await script(), /javac -Xlint:all -Werror/)
  })

  it('dexes with the pinned r8 jar', async () => {
    assert.match(await script(), /r8-9\.5\.34\.jar[\s\S]*com\.android\.tools\.r8\.D8/)
  })

  it('aligns before signing, since aligning a signed apk breaks its signature', async () => {
    const body = await script()
    const align = body.search(/^\s*zipalign /m)
    const sign = body.search(/^\s*apksigner sign /m)
    assert.ok(align >= 0 && sign >= 0, 'both zipalign and apksigner sign must run')
    assert.ok(align < sign)
  })

  it('verifies the signed apk before reporting success', async () => {
    assert.match(await script(), /apksigner verify/)
  })
})

describe('the serve recipe', () => {
  it('holds a wake lock while the server runs so Android cannot reap it in the background', () => {
    assert.match(recipe('serve'), /termux-wake-lock/)
  })

  it('releases the wake lock when the server stops', () => {
    assert.match(recipe('serve'), /trap[^\n]*termux-wake-unlock/)
  })
})

describe('the restart recipe', () => {
  it('detaches the server from stdin so a background start cannot hang its caller', () => {
    assert.match(
      recipe('restart'),
      /< \/dev\/null/,
      'the long-lived server must not hold stdin open',
    )
  })

  it('stops the running server before starting a new one', () => {
    assert.match(recipe('restart'), /kill/)
  })

  it('holds a wake lock for the detached server so Android cannot reap it', () => {
    assert.match(recipe('restart'), /termux-wake-lock/)
  })

  it("waits for pi-serve's root over https, open to every caller, before declaring the restart done", () => {
    assert.match(recipe('restart'), /fetch\('https:\/\/127\.0\.0\.1:7777\/'\)/)
    assert.match(recipe('restart'), /NODE_EXTRA_CA_CERTS=.*identity\/cert\.pem/)
  })

  it('reports failure with the server log when the health endpoint never comes up', () => {
    const body = recipe('restart')
    assert.match(body, /exit 1/)
    assert.match(body, /tail[\s\S]*serve\.log/)
  })
})

describe('when a screenshot is taken', () => {
  const page = {
    start: 0,
    quietSince: 0,
    fontsLoaded: true,
    animating: false,
    quiet: 400,
    limit: 10_000,
  }

  it('waits while the network is still busy, so a page that renders after a fetch is caught rendered', () => {
    assert.equal(settled({ ...page, now: 1000, quietSince: 900 }), false)
    assert.equal(settled({ ...page, now: 1000, quietSince: 500 }), true)
  })

  it('waits for the fonts and for running animations', () => {
    assert.equal(settled({ ...page, now: 1000, fontsLoaded: false }), false)
    assert.equal(settled({ ...page, now: 1000, animating: true }), false)
  })

  it('gives up waiting at the limit and shoots anyway', () => {
    assert.equal(settled({ ...page, now: 10_000, quietSince: 9_900, animating: true }), true)
  })

  it('drives firefox over webdriver bidi, not the one-shot --screenshot flag', async () => {
    const source = await readFile(new URL('../tools/visual/ff-shot.mjs', import.meta.url), 'utf8')
    assert.match(source, /'--remote-debugging-port'/)
    assert.doesNotMatch(source, /'--screenshot'/)
  })
})
