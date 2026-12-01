import assert from 'node:assert/strict'
import { test } from 'node:test'
import { callModel, PLUGIN_SESSION_ID } from '../src/ai.js'
import { generateImage, imageUrlCandidates } from '../src/images.js'

const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex')
const GATEWAY = { baseUrl: 'http://gw.test:11435/gateway/v1', model: 'image-model', apiKey: 'secret-key-1234', size: '', quality: '', extra: '{"output_format":"png"}' }

test('Image URLs preserve gateway mount paths', () => {
  assert.deepEqual(imageUrlCandidates('/v1/images/x/content', GATEWAY.baseUrl), [
    'http://gw.test:11435/gateway/v1/images/x/content',
    'http://gw.test:11435/gateway/v1/v1/images/x/content',
    'http://gw.test:11435/v1/images/x/content',
  ])
  assert.deepEqual(imageUrlCandidates('/gateway/v1/images/x/content', GATEWAY.baseUrl), ['http://gw.test:11435/gateway/v1/images/x/content'])
  assert.deepEqual(imageUrlCandidates('/v1/images/x', 'https://api.example/v1'), ['https://api.example/v1/images/x'])
  assert.deepEqual(imageUrlCandidates('https://cdn.example/a.png', GATEWAY.baseUrl), ['https://cdn.example/a.png'])
  assert.deepEqual(imageUrlCandidates('javascript:alert(1)', GATEWAY.baseUrl), [])
  assert.deepEqual(imageUrlCandidates('', GATEWAY.baseUrl), [])
})

test('Relative images download without rendering again', async () => {
  const seen = []
  const gateway = async (url, init) => {
    const href = String(url)
    seen.push([init?.method ?? 'GET', href, init?.headers?.authorization])
    if (href.endsWith('/images/generations')) return new Response(JSON.stringify({ data: [{ b64_json: null, url: '/v1/images/abc/content', file_path: '/srv/abc.png' }] }))
    if (href === 'http://gw.test:11435/gateway/v1/images/abc/content') return new Response(PNG)
    return new Response('not found', { status: 404 })
  }
  const result = await generateImage(GATEWAY, 'a paper boat', { fetchImpl: gateway })
  assert.equal(result.ext, '.png')
  assert.equal(seen.filter(([method]) => method === 'POST').length, 1)
  assert.deepEqual(seen[1], ['GET', 'http://gw.test:11435/gateway/v1/images/abc/content', 'Bearer secret-key-1234'])
})

test('Invalid download paths keep the original error', async () => {
  let posts = 0
  const missing = async (url) => {
    if (String(url).endsWith('/images/generations')) {
      posts += 1
      return new Response(JSON.stringify({ data: [{ b64_json: null, url: '/v1/images/abc/content' }] }))
    }
    return new Response('', { status: 404 })
  }
  await assert.rejects(generateImage(GATEWAY, 'p', { fetchImpl: missing }), err => /404/.test(err.message) && !/reach the image service/.test(err.message))
  assert.equal(posts, 1)

  posts = 0
  const garbage = async () => {
    posts += 1
    return new Response(JSON.stringify({ data: [{ url: 'http://' }] }))
  }
  await assert.rejects(generateImage(GATEWAY, 'p', { fetchImpl: garbage }), err => !/reach the image service/.test(err.message))
  assert.equal(posts, 1)

  const onlyPath = async () => new Response(JSON.stringify({ data: [{ b64_json: null, url: null, file_path: '/srv/abc.png' }] }))
  await assert.rejects(generateImage(GATEWAY, 'p', { fetchImpl: onlyPath }), /file path on its own machine/)
})

test('External image URLs exclude private addresses', async () => {
  const internal = async (url) => (String(url).endsWith('/images/generations')
    ? new Response(JSON.stringify({ data: [{ url: 'http://127.0.0.1/x.png' }] }))
    : new Response(PNG))
  await assert.rejects(generateImage(GATEWAY, 'p', { fetchImpl: internal }), /machine|private network/)
})

test('Model requests include a stable session identifier', async () => {
  const requests = []
  const ctx = {
    get(name) {
      if (name === 'agentDefaultModel') return { currentSelection: () => ({ provider: 'opencode-go', model: 'deepseek-v4.1-flash' }) }
      if (name === 'llm') {
        return {
          prepareCall: async () => ({
            config: {},
            async* stream(request) {
              requests.push(request)
              yield { type: 'text-delta', text: 'ok' }
            },
          }),
        }
      }
      return undefined
    },
  }
  await callModel(ctx, { system: 's', user: 'u' })
  await callModel(ctx, { system: 's', user: 'u' })
  await callModel(ctx, { system: 's', user: 'u', sessionId: 'custom' })
  assert.match(PLUGIN_SESSION_ID, /^dsh-media-desk-[\da-f-]{36}$/)
  assert.deepEqual(requests.map(row => row.sessionId), [PLUGIN_SESSION_ID, PLUGIN_SESSION_ID, 'custom'])
})

test('Assistant model selection can follow the default or pin a provider', async () => {
  const { modelInfo, setAssistantModel } = await import('../src/ai.js')
  const { Settings } = await import('../src/settings.js')
  const { mkdtemp, rm } = await import('node:fs/promises')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const ctx = { get: name => (name === 'llm' ? {} : name === 'agentDefaultModel' ? { currentSelection: () => ({ provider: 'deepseek', model: 'deepseek-chat' }) } : undefined) }
  try {
    assert.equal(modelInfo(ctx).model, 'deepseek-chat')
    setAssistantModel({ provider: 'opencode-go', model: 'deepseek-v4.1-flash' })
    assert.deepEqual(modelInfo(ctx), { provider: 'opencode-go', model: 'deepseek-v4.1-flash', label: 'deepseek-v4.1-flash' })
    setAssistantModel({ provider: '', model: '' })
    assert.equal(modelInfo(ctx).model, 'deepseek-chat')
  } finally {
    setAssistantModel(null)
  }

  const dir = await mkdtemp(join(tmpdir(), 'media-desk-'))
  try {
    const settings = new Settings(dir)
    assert.deepEqual((await settings.read()).assistant, { provider: '', model: '' })
    await settings.update({ assistant: { provider: ' opencode-go ', model: 'm' } })
    assert.deepEqual((await settings.read()).assistant, { provider: 'opencode-go', model: 'm' })
    await assert.rejects(settings.update({ assistant: { provider: 'opencode-go', model: '' } }), /together/)
    await settings.update({ voice: 'x' })
    assert.deepEqual((await settings.read()).assistant, { provider: 'opencode-go', model: 'm' })
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('Saving preserves external edits and separates duplicate titles', async () => {
  const { saveProduction } = await import('../src/export.js')
  const { mkdtemp, readdir, readFile, rm, writeFile } = await import('node:fs/promises')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const dir = await mkdtemp(join(tmpdir(), 'media-desk-issue16-'))
  try {
    const options = { filesDir: join(dir, 'files'), exportDir: join(dir, 'out') }
    const first = { title: 'Same title', article: '## Intro\n\nFirst.' }
    const saved = await saveProduction(first, options)
    assert.deepEqual(saved.backups, [])
    Object.assign(first, { savedPath: saved.path, savedHashes: saved.hashes })

    first.article = '## Intro\n\nSecond.'
    const again = await saveProduction(first, options)
    assert.equal(again.path, saved.path)
    assert.deepEqual(again.backups, [])
    assert.deepEqual(await readdir(saved.path), ['script.md'])
    first.savedHashes = again.hashes

    await writeFile(join(saved.path, 'script.md'), 'Edited externally')
    first.article = '## Intro\n\nThird.'
    const third = await saveProduction(first, options)
    assert.equal(third.backups.length, 1)
    assert.match(third.backups[0], /^script\.edited-[a-f0-9-]{36}\.md$/)
    assert.equal(await readFile(join(saved.path, third.backups[0]), 'utf8'), 'Edited externally')
    assert.match(await readFile(join(saved.path, 'script.md'), 'utf8'), /Third/)

    const same = await saveProduction({ ...first, savedHashes: {} }, options)
    assert.deepEqual(same.backups, [])

    await writeFile(join(saved.path, 'script.md'), 'Saved by an older version')
    assert.equal((await saveProduction({ ...first, savedHashes: undefined }, options)).backups.length, 1)

    const other = await saveProduction({ title: 'Same title', article: 'Another draft.' }, options)
    assert.equal(other.path, join(dir, 'out', 'Same title 2'))
    assert.match(await readFile(join(saved.path, 'script.md'), 'utf8'), /Third/)
    assert.equal((await saveProduction({ title: 'Same title', article: 'Third draft.' }, options)).path, join(dir, 'out', 'Same title 3'))
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('Cumulative import metrics take precedence over manual entries', async () => {
  const { computeInsights, proposeRules } = await import('../src/learn.js')
  const state = {
    items: [
      { id: 'a', title: 'Imported', platform: 'X', status: 'published' },
      { id: 'b', title: 'Manual', platform: 'Reddit', status: 'published' },
    ],
    accounts: [], skills: [],
    metrics: [
      { id: 'm1', itemId: 'a', platform: 'X', date: '2026-11-01T04:00:00Z', views: 120, likes: 12, externalId: 'X:1', fetchedAt: '2026-11-10T00:00:00Z' },
      { id: 'm2', itemId: 'a', platform: 'X', date: '2026-11-05T04:00:00Z', views: 100, likes: 10 },
      { id: 'm3', itemId: 'b', platform: 'Reddit', date: '2026-11-02T04:00:00Z', views: 30, likes: 1 },
      { id: 'm4', itemId: 'b', platform: 'Reddit', date: '2026-11-03T04:00:00Z', views: 20, likes: 2 },
      { id: 'm5', itemId: null, platform: 'Reddit', date: '2026-11-04T04:00:00Z', views: 5 },
    ],
  }
  const data = computeInsights(state)
  assert.equal(data.views, 175)
  assert.deepEqual(data.top.map(row => [row.id, row.views]), [['a', 120], ['b', 50]])
  assert.deepEqual(data.platforms.map(row => [row.platform, row.views]), [['X', 120], ['Reddit', 55]])
  assert.equal(data.daily.reduce((total, day) => total + day.views, 0), 175)
  assert.equal(data.imported, true)
  assert.equal(data.skipped, 1)
  assert.doesNotThrow(() => proposeRules(state))

  const manual = computeInsights({ ...state, metrics: state.metrics.filter(row => !row.externalId) })
  assert.equal(manual.views, 155)
  assert.equal(manual.imported, false)
  assert.equal(manual.skipped, 0)
})
