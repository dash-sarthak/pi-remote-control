import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, it } from 'node:test'
import { loadSearchConfig } from '../src/search-config.mjs'

describe('the search config loader', () => {
  /** @type {string[]} */
  const dirs = []

  afterEach(async () => {
    while (dirs.length > 0) {
      const dir = dirs.pop()
      if (dir !== undefined) await rm(dir, { recursive: true, force: true })
    }
  })

  /**
   * A fresh config directory, optionally seeded with a search.json.
   * @param {string} [fileBody]
   * @returns {Promise<string>}
   */
  const configDir = async (fileBody) => {
    const dir = await mkdtemp(join(tmpdir(), 'pichat-search-'))
    dirs.push(dir)
    if (fileBody !== undefined) await writeFile(join(dir, 'search.json'), fileBody)
    return dir
  }

  it('reads the exa key from search.json in the config dir', async () => {
    const dir = await configDir('{"exaApiKey": "file-exa"}')
    assert.deepEqual(await loadSearchConfig(dir, {}), { exaApiKey: 'file-exa' })
  })

  it('lets PICHAT_EXA_API_KEY override the file', async () => {
    const dir = await configDir('{"exaApiKey": "file-exa"}')
    assert.deepEqual(await loadSearchConfig(dir, { PICHAT_EXA_API_KEY: 'env-exa' }), {
      exaApiKey: 'env-exa',
    })
  })

  it('lets PICHAT_ZAI_API_KEY override the file', async () => {
    const dir = await configDir('{"zaiApiKey": "file-zai"}')
    assert.deepEqual(await loadSearchConfig(dir, { PICHAT_ZAI_API_KEY: 'env-zai' }), {
      zaiApiKey: 'env-zai',
    })
  })

  it('falls back to the pi auth.json credential for zai search', async () => {
    const dir = await configDir()
    const piAuth = await mkdtemp(join(tmpdir(), 'pichat-piauth-'))
    dirs.push(piAuth)
    await writeFile(
      join(piAuth, 'auth.json'),
      '{"zai-coding-cn": {"type": "api_key", "key": "pi-key"}}',
    )
    assert.deepEqual(await loadSearchConfig(dir, {}, join(piAuth, 'auth.json')), {
      zaiApiKey: 'pi-key',
    })
  })

  it('prefers an explicit zai key over the pi credential', async () => {
    const dir = await configDir('{"zaiApiKey": "file-zai"}')
    const piAuth = await mkdtemp(join(tmpdir(), 'pichat-piauth-'))
    dirs.push(piAuth)
    await writeFile(
      join(piAuth, 'auth.json'),
      '{"zai-coding-cn": {"type": "api_key", "key": "pi-key"}}',
    )
    assert.deepEqual(await loadSearchConfig(dir, {}, join(piAuth, 'auth.json')), {
      zaiApiKey: 'file-zai',
    })
  })

  it('ignores a missing or malformed pi auth file', async () => {
    const dir = await configDir()
    assert.deepEqual(await loadSearchConfig(dir, {}, '/nonexistent/auth.json'), {})
    const piAuth = await mkdtemp(join(tmpdir(), 'pichat-piauth-'))
    dirs.push(piAuth)
    await writeFile(join(piAuth, 'auth.json'), 'not json')
    assert.deepEqual(await loadSearchConfig(dir, {}, join(piAuth, 'auth.json')), {})
  })

  it('falls back to the environment variable when no config file exists', async () => {
    const dir = await configDir()
    assert.deepEqual(await loadSearchConfig(dir, { PICHAT_EXA_API_KEY: 'env-exa' }), {
      exaApiKey: 'env-exa',
    })
  })

  it('returns an empty config when nothing is configured', async () => {
    const dir = await configDir()
    assert.deepEqual(await loadSearchConfig(dir, {}), {})
  })

  it('ignores a malformed config file instead of failing startup', async () => {
    const dir = await configDir('{ not json')
    assert.deepEqual(await loadSearchConfig(dir, {}), {})
    assert.deepEqual(await loadSearchConfig(dir, { PICHAT_EXA_API_KEY: 'env-exa' }), {
      exaApiKey: 'env-exa',
    })
  })
})
