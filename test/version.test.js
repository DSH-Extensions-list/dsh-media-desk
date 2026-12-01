import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createVersionCheck, currentVersion, isNewerRelease } from '../src/version.js'

test('release tags compare stable and prerelease versions', () => {
  assert.ok(currentVersion())
  assert.equal(isNewerRelease('v3.3.0', '3.3.0-rc.2'), true)
  assert.equal(isNewerRelease('v3.3.0-alpha.1', '3.3.0'), false)
  assert.equal(isNewerRelease('invalid', '3.3.0'), false)
})

test('concurrent version checks share a request, retry failures and retain the last release', async () => {
  let clock = 0
  let count = 0
  let online = true
  const check = createVersionCheck({ now: () => clock, fetchImpl: async url => {
    assert.equal(url, 'https://api.github.com/repos/DSH-Extensions-list/dsh-media-desk/releases/latest')
    count++
    return { ok: online, json: async () => ({ tag_name: 'v99.0.0' }) }
  } })
  await Promise.all([check.read(), check.read()])
  assert.equal((await check.read()).updateAvailable, true)
  assert.equal(count, 1)
  clock += 3600000
  online = false
  assert.equal((await check.read()).failed, true)
  assert.equal((await check.read()).latest, '99.0.0')
  assert.equal(count, 2)
  clock += 30000
  online = true
  assert.equal((await check.read()).failed, false)
  assert.equal(count, 3)
})
