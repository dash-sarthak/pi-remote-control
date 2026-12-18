#!/usr/bin/env node
import { existsSync } from 'node:fs'
import { mkdir, readdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { createCaptureBroker } from './captures.mjs'
import { createFileStore } from './files.mjs'
import { chatContextExtension } from './chat-context.mjs'
import { identityDir, loadIdentity } from './identity.mjs'
import { createBashEditGuard } from './edit-bash-guard.mjs'
import { defaultRules, loadRuleFiles, userRulesDir } from './edit-rules.mjs'
import { createEditExtension } from './edit-tool.mjs'
import { videoEvictionExtension } from './eviction.mjs'
import {
  createInstallDecisions,
  createInstallGuard,
  createInstallTool,
  runApt,
} from './installs.mjs'
import { createPiSessions } from './pi-sessions.mjs'
import { createQuotaBook, quotaWatchExtension } from './quota-book.mjs'
import { notifyPairing, notifyReply } from './notify.mjs'
import { forgetToolsToken, loadPairing } from './pairing.mjs'
import { latestVersionDir } from './releases.mjs'
import { loadSearchConfig } from './search-config.mjs'
import { createBenchTool } from './bench-tool.mjs'
import { createScreenshotTool } from './screenshot-tool.mjs'
import { createServer } from './server.mjs'
import { createArtifactStore } from './artifacts.mjs'
import { createArtifactTool } from './artifact-tool.mjs'
import { createSessionIndex } from './session-index.mjs'
import { createWebSearchTool } from './web-search.mjs'
import { createVoicePort, whisperPaths } from './whisper.mjs'
import { createWatchTool, videoPrewarmExtension } from './watch-tool.mjs'
import { createFrameTool, looksToJpegs, lookLine, stripOf } from './frame-tool.mjs'
import { createAsr } from './asr.mjs'
import { createLocalVideo } from './local-video.mjs'
import { createRetina } from './retina.mjs'
import { createVideoIndex } from './video-index.mjs'
import { createYtdlp, runYtdlp } from './yt-dlp.mjs'
import { createYouTube } from './youtube.mjs'
import { createSearchTool } from './search-tool.mjs'
import { bashOnPath } from './shell-tool.mjs'
import { sealProcess } from './nodump.mjs'
import { recordPid } from './pidfile.mjs'
import { createSponsorBlock } from './sponsorblock.mjs'
import { createArchives } from './archives.mjs'
import { readRules } from './bpc.mjs'
import { createFetchTool } from './fetch-tool.mjs'
import { createPageReader } from './page-reader.mjs'
import { runPdftotext } from './pdf.mjs'

const PORT = 7777
const HOST = '127.0.0.1'
const RELEASES = join(process.env.HOME ?? '', '.pi/agent/install/releases')
const PUBLIC_DIR = new URL('../public', import.meta.url).pathname
const VENDOR_DIR = new URL('../vendor', import.meta.url).pathname
const FIXTURES_DIR = new URL('../tools/visual', import.meta.url).pathname
const PICHAT_DIR = join(process.env.HOME ?? '', '.pichat')
const WORKSPACES_FILE = join(PICHAT_DIR, 'workspaces.json')
const PI_AUTH_FILE = join(process.env.HOME ?? '', '.pi/agent/auth.json')
const HOME = process.env.HOME ?? ''
const DEFAULT_WORKSPACE = join(HOME, 'conversations')

/**
 * Import the pi SDK entry and its TypeBox schema builder from the newest
 * installed release.
 *
 * @returns {Promise<Parameters<typeof createPiSessions>[0] & { Type: Parameters<typeof createWebSearchTool>[0]['type'] & Parameters<typeof createBenchTool>[0]['type'] & Parameters<typeof createFrameTool>[0]['type'], getAgentDir: () => string, SettingsManager: { create(cwd: string, agentDir: string): { getDefaultProvider(): string | undefined, getDefaultModel(): string | undefined, getShellPath(): string | undefined } } }>}
 */
const importPi = async () => {
  const release = latestVersionDir(RELEASES)
  if (release === null) {
    throw new Error(`no pi release found under ${RELEASES}`)
  }
  const entry = join(release, 'node_modules/@earendil-works/pi-coding-agent/dist/index.js')
  if (!existsSync(entry)) {
    throw new Error(`pi SDK entry missing: ${entry}`)
  }
  const typebox = join(release, 'node_modules/typebox/build/index.mjs')
  if (!existsSync(typebox)) {
    throw new Error(`typebox missing from pi release: ${typebox}`)
  }
  const [pi, type] = await Promise.all([
    import(pathToFileURL(entry).href),
    import(pathToFileURL(typebox).href),
  ])
  return { ...pi, Type: type.Type }
}

const main = async () => {
  sealProcess()
  recordPid()
  const pi = await importPi()
  const searchConfig = await loadSearchConfig(PICHAT_DIR, process.env, PI_AUTH_FILE)
  const webSearch = createWebSearchTool({
    type: pi.Type,
    config: searchConfig,
    fetch: globalThis.fetch,
  })
  const captures = createCaptureBroker()
  const screenshot = createScreenshotTool({
    type: pi.Type,
    captures,
    fixtures: async () =>
      (await readdir(FIXTURES_DIR).catch(() => []))
        .filter((file) => file.endsWith('.html'))
        .map((file) => file.slice(0, -'.html'.length))
        .sort(),
  })
  const bench = createBenchTool({ type: pi.Type, captures })
  const installs = createInstallDecisions()
  const install = createInstallTool({ type: pi.Type, apt: runApt, decisions: installs })
  const fetcher = globalThis.fetch
  const youtube = createYouTube({ fetch: fetcher })
  const ytdlp = createYtdlp({ run: runYtdlp, fetch: fetcher })
  const videos = createVideoIndex({ root: join(PICHAT_DIR, 'videos') })
  const watch = createWatchTool({
    type: pi.Type,
    youtube,
    ytdlp,
    root: join(PICHAT_DIR, 'videos'),
    sponsorblock: createSponsorBlock({ fetch: fetcher }),
    index: videos,
  })
  const frame = createFrameTool({ type: pi.Type, index: videos, kept: (key) => watch.kept(key) })
  // An uploaded video: indexed where it lies, heard by the house speech model,
  // kept as a watched video — the file store starts it the moment the upload ends
  const localVideo = createLocalVideo({
    root: join(PICHAT_DIR, 'videos'),
    index: videos,
    asr: createAsr({ paths: whisperPaths(HOME), dir: tmpdir() }),
  })
  // The pre-turn pick: what a message about a watched video is shown of it
  const retina = createRetina({
    root: join(PICHAT_DIR, 'videos'),
    watched: (key) => watch.kept(key),
    index: videos,
    sheets: (key, fromMs, toMs) => watch.sheetsFor(key, fromMs, toMs),
    frames: (made, url, looks) =>
      looksToJpegs({ made, url, looks }).then((shown) =>
        shown.map((each) => ({
          jpeg: each.jpeg,
          line: lookLine(each.look, each.source, each.size, each.source.note),
        })),
      ),
    strip: (made, moments) => stripOf({ made, url: made.url, moments }),
  })
  const search = createSearchTool({ type: pi.Type, youtube, ytdlp })
  // The fetch tool reads pages whole; BPC's rules say how to ask, and when
  // a site still withholds, the public archives are asked next
  const bpc = await readRules(join(VENDOR_DIR, 'bpc', 'sites.json'))
  console.log(
    bpc.vendored
      ? `BPC rules ${bpc.index.source?.version ?? '?'} vendored (package sha256 ${bpc.index.source?.sha256.slice(0, 12) ?? '?'})`
      : 'BPC rules not vendored: fetch reads pages without paywall bypass (tools/fetch-bpc.sh)',
  )
  const pageReader = createPageReader({
    fetch: fetcher,
    rules: bpc.index,
    archives: createArchives({ fetch: fetcher }),
    pdf: runPdftotext,
    tmp: tmpdir(),
  })
  const fetchPage = createFetchTool({ type: pi.Type, reader: pageReader })
  // pi finds bash with `which`, which this Termux lacks, and falls back to
  // dash; the shell is resolved once here, for every session's commands
  const settingsManager = pi.SettingsManager.create(DEFAULT_WORKSPACE, pi.getAgentDir())
  const shellPath = settingsManager.getShellPath() ?? bashOnPath(process.env.PATH ?? '')
  const index = createSessionIndex({ root: join(pi.getAgentDir(), 'sessions') })
  const artifacts = createArtifactStore(join(pi.getAgentDir(), 'sessions'))
  const artifact = createArtifactTool({ type: pi.Type, artifacts })
  const rules = [...defaultRules(), ...(await loadRuleFiles([userRulesDir(HOME)]))]
  const quotaBook = createQuotaBook()
  const sessions = {
    ...createPiSessions(pi, {
      customTools: [
        webSearch,
        screenshot,
        bench,
        install,
        watch,
        frame,
        search,
        artifact,
        fetchPage,
      ],
      extensions: [
        chatContextExtension({ conversationsDir: DEFAULT_WORKSPACE, home: HOME }),
        createEditExtension({ type: pi.Type, rules }),
        createBashEditGuard(),
        createInstallGuard(),
        quotaWatchExtension({ book: quotaBook }),
        videoPrewarmExtension({ warm: watch.warm }),
        videoEvictionExtension(),
      ],
      visionTools: [screenshot.name, bench.name, frame.name],
      trashDir: join(PICHAT_DIR, 'trash'),
      ...(shellPath === undefined ? {} : { shellPath }),
      settingsDefault: () => {
        const settings = pi.SettingsManager.create(DEFAULT_WORKSPACE, pi.getAgentDir())
        return { provider: settings.getDefaultProvider(), id: settings.getDefaultModel() }
      },
    }),
    search: index.search,
  }
  await mkdir(PICHAT_DIR, { recursive: true })
  await mkdir(DEFAULT_WORKSPACE, { recursive: true })
  const identity = await loadIdentity(identityDir(HOME))
  await forgetToolsToken(identityDir(HOME))
  const pairing = await loadPairing({
    file: join(identityDir(HOME), 'clients.json'),
    notify: notifyPairing,
  })
  const server = createServer({
    tls: { key: identity.key, cert: identity.cert },
    pairing,
    sessions,
    notify: notifyReply,
    publicDir: PUBLIC_DIR,
    workspacesFile: WORKSPACES_FILE,
    defaultWorkspace: DEFAULT_WORKSPACE,
    captures,
    fixturesDir: FIXTURES_DIR,
    files: createFileStore(join(PICHAT_DIR, 'files'), { video: localVideo }),
    installs,
    artifacts,
    // Parakeet: the LibriSpeech-only zipformer (zipformer.mjs) misheard
    // real dictation badly; it stays as the sherpa-onnx port for a better model
    voice: createVoicePort({
      home: HOME,
      serveSrc: join(import.meta.dirname, '..', 'tools', 'parakeet-serve.cpp'),
    }),
    quotaBook,
    retina,
  })
  server.listen(PORT, HOST, () => {
    console.log(`pi-serve listening on https://${HOST}:${PORT} (pin sha256/${identity.pin})`)
    index.warm().catch((error) => console.error('search index warm-up failed', error))
  })
}

main().catch((error) => {
  console.error(error)
  process.exit(1)
})
