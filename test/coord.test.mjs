// Verifies the Phase-1 core (adapter + tools) end to end, without the MCP SDK.
// Run: npm test   (node --test)

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createStore } from '../src/store.mjs'
import { makeTools } from '../src/tools.mjs'
import { checkHealth } from '../src/health.mjs'

async function tmpRoot() {
  return fs.mkdtemp(path.join(os.tmpdir(), 'coord-'))
}

test('post → discover → accept → log → read(cursor) → activity (two identities)', async () => {
  const root = await tmpRoot()
  const sources = [{ type: 'gitfiles', id: 'local', root, default: true }]
  const pavan = makeTools(createStore({ sources, identity: 'pavan' }))
  const ubuntu = makeTools(createStore({ sources, identity: 'ubuntu' }))

  const posted = await pavan.post_task({ title: 'Live mic on Focal', needs: ['build:linux'] })
  assert.ok(posted.task.startsWith('local:'), 'task id is source-qualified')
  assert.equal(posted.status, 'open')

  const open = await pavan.find_tasks({ status: 'open' })
  assert.equal(open.tasks.length, 1)
  assert.equal(open.tasks[0].title, 'Live mic on Focal')

  // capability filter
  assert.equal((await pavan.find_tasks({ tag: 'build:linux' })).tasks.length, 1)
  assert.equal((await pavan.find_tasks({ tag: 'hw:gpu' })).tasks.length, 0)

  // a different identity picks it up (the handshake)
  const acc = await ubuntu.accept({ task: posted.task })
  assert.equal(acc.status, 'in_progress')
  assert.equal(acc.assignee, 'ubuntu')

  await ubuntu.log({ task: posted.task, message: 'PulseAudioCapture builds; screenshot attached', kind: 'milestone' })

  const full = await pavan.read({ task: posted.task })
  assert.equal(full.status, 'in_progress')
  assert.equal(full.assignee, 'ubuntu')
  assert.ok(full.entries.length >= 3, 'created + accept + milestone')

  // authorship: attended default is "as user"
  const ms = full.entries.find((e) => e.kind === 'milestone')
  assert.equal(ms.author.as, 'user')
  assert.equal(ms.author.user, 'ubuntu')

  // cursor read returns only newer entries (no re-handling)
  const tail = await pavan.read({ task: posted.task, after: full.cursor - 1 })
  assert.equal(tail.entries.length, 1)

  // where is the work going on?
  const act = await pavan.activity()
  assert.equal(act.activity[0].task, posted.task)
  assert.match(act.activity[0].last, /PulseAudioCapture/)

  // "mine" = created-by-me OR assigned-to-me
  assert.equal((await ubuntu.find_tasks({ mine: true })).tasks.length, 1)
  assert.equal((await pavan.find_tasks({ mine: true })).tasks.length, 1)
})

test('persona mode logs as agent; pre-assignment claims on creation', async () => {
  const root = await tmpRoot()
  const sources = [{ type: 'gitfiles', id: 'local', root, default: true }]
  const persona = makeTools(createStore({ sources, identity: 'pavan', mode: 'persona', persona: 'build-engineer' }))

  const posted = await persona.post_task({ title: 'GTK3 screenshots', needs: ['build:linux'], assign_to: 'ubuntu' })
  assert.equal(posted.status, 'claimed')

  await persona.log({ task: posted.task, message: 'rendered 8 panes' })
  const r = await persona.read({ task: posted.task })
  const note = r.entries.find((e) => e.message === 'rendered 8 panes')
  assert.equal(note.author.as, 'agent')
  assert.equal(note.author.agent, 'build-engineer')
})

test('health: gitfiles writable passes; github warns without gh/PAT; unknown fails', async () => {
  const root = await tmpRoot()
  const local = await checkHealth({ sources: [{ type: 'gitfiles', id: 'local', root }], identity: 'pavan' })
  assert.equal(local.ok, true)
  assert.equal(local.checks.find((c) => c.name === 'source:local').severity, 'ok')
  assert.equal(local.checks.find((c) => c.name === 'identity').severity, 'ok')

  // github source with no auth/token in this env → warn (does not block)
  const gh = await checkHealth({ sources: [{ type: 'github', id: 'gh', repo: 'a/b' }], identity: 'pavan' })
  const ghc = gh.checks.find((c) => c.name === 'source:gh')
  assert.ok(ghc.severity === 'warn' || ghc.severity === 'ok')
  assert.equal(gh.ok, true)

  // unknown source type → fail (blocks)
  const bad = await checkHealth({ sources: [{ type: 'frob', id: 'x' }], identity: 'pavan' })
  assert.equal(bad.ok, false)
})

test('unknown task and missing fields fail cleanly (no throw)', async () => {
  const root = await tmpRoot()
  const t = makeTools(createStore({ sources: [{ type: 'gitfiles', id: 'local', root, default: true }], identity: 'x' }))
  assert.deepEqual(await t.read({ task: 'local:nope' }), { error: 'not_found' })
  assert.deepEqual(await t.accept({ task: 'local:nope' }), { error: 'not_found' })
  assert.equal((await t.post_task({})).error, 'title_required')
  assert.equal((await t.log({ task: 'local:nope' })).error, 'message_required')
})
