// Verifies Step 1 of the loop design: the human gate (await/pending/resolve) and
// sub-agent leases (one worker per task, token-fenced, idempotent release).

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createStore } from '../src/store.mjs'
import { makeTools } from '../src/tools.mjs'

const tmp = () => fs.mkdtemp(path.join(os.tmpdir(), 'coord-gate-'))

test('human gate: await_input parks, pending lists, resolve resumes (attributed to human)', async () => {
  const root = await tmp()
  const sources = [{ type: 'gitfiles', id: 'local', root, default: true }]
  const orch = makeTools(createStore({ sources, identity: 'orchestrator', mode: 'persona', persona: 'orchestrator' }))
  const human = makeTools(createStore({ sources, identity: 'pavan' }))

  const { task } = await orch.post_task({ title: 'Migrate schema', needs: ['db'] })
  await orch.accept({ task })

  const g = await orch.await_input({ task, question: 'v2 or legacy?', why: 'irreversible', trigger: 'irreversible', options: ['v2', 'legacy', 'abort'], recommend: 'v2' })
  assert.equal(g.status, 'needs_human')
  assert.match(g.ask, /^ask-\d+$/)

  // idempotent re-ask (no question storm)
  assert.equal((await orch.await_input({ task, question: 'v2 or legacy?' })).already, true)

  // parked → excluded from claim scans, present in the human inbox
  assert.equal((await orch.find_tasks({ status: 'open' })).tasks.length, 0)
  const pend = (await human.pending_inputs({})).pending
  assert.equal(pend.length, 1)
  assert.equal(pend[0].ask.question, 'v2 or legacy?')
  assert.equal(pend[0].ask.recommend, 'v2')

  // stale answer rejected
  assert.equal((await human.resolve_input({ task, answer: 'v2', ask: 'ask-999' })).error, 'ask_mismatch')

  // resolve → resumes; answer attributed to the human
  assert.equal((await human.resolve_input({ task, answer: 'v2' })).status, 'in_progress')
  assert.equal((await human.pending_inputs({})).pending.length, 0)
  const ans = (await orch.read({ task })).entries.find((e) => e.kind === 'answer')
  assert.equal(ans.author.user, 'pavan')
  assert.equal(ans.answer.choice, 'v2')

  // double-answer rejected
  assert.equal((await human.resolve_input({ task, answer: 'v2' })).error, 'no_pending_ask')
})

test('leases: one worker per task, token-fenced, idempotent release, re-acquirable', async () => {
  const root = await tmp()
  const sources = [{ type: 'gitfiles', id: 'local', root, default: true }]
  const orch = makeTools(createStore({ sources, identity: 'orchestrator' }))

  const { task } = await orch.post_task({ title: 'Build', needs: ['build'] })
  await orch.accept({ task })

  const l1 = await orch.lease_acquire({ task, ttl_sec: 600, worker: 'w1' })
  assert.ok(l1.token)
  assert.equal((await orch.lease_acquire({ task })).busy, true) // no double-spawn
  assert.equal((await orch.lease_renew({ task, token: 'bogus' })).error, 'lease_lost') // fencing
  assert.ok((await orch.lease_renew({ task, token: l1.token })).ok)

  const rel = await orch.lease_release({ task, token: l1.token, outcome: 'done', message: 'built' })
  assert.equal(rel.status, 'done')
  assert.equal((await orch.lease_release({ task, token: l1.token })).already_released, true) // idempotent
  assert.ok((await orch.lease_acquire({ task })).ok) // re-acquirable after release
})
