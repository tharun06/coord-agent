// Verifies persona loading from personas/<id>.md and graceful handling of a
// missing persona.

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { loadPersona } from '../src/persona.mjs'

test('loads a persona md with frontmatter + standing prompt', async () => {
  const p = await loadPersona('build-engineer')
  assert.equal(p.id, 'build-engineer')
  assert.ok(Array.isArray(p.capabilities))
  assert.ok(p.capabilities.includes('build:linux'))
  assert.equal(p.voice, 'agent')
  assert.match(p.standingPrompt, /Linux build engineer/)
})

test('a missing persona is handled, not thrown', async () => {
  const p = await loadPersona('does-not-exist')
  assert.equal(p.missing, true)
  assert.equal(p.standingPrompt, '')
})

test('null id returns null', async () => {
  assert.equal(await loadPersona(null), null)
})
