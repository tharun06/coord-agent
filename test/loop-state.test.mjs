// Verifies Step 2: the self-pacing loop runtime — singleton tick lease, the
// disabled/waiting gates, monotonic cursors, idle backoff, and the in-flight
// registry. Runtime persists via the gitfiles doc store (sync off in the test).

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createStore } from '../src/store.mjs'
import { makeTools } from '../src/tools.mjs'
import { loadProfile } from '../src/config.mjs'

test('loop_claim singleton + gates, loop_ack monotonic, backoff, inflight', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'coord-loop-'))
  const cfgPath = path.join(root, 'proj.json')
  await fs.writeFile(cfgPath, JSON.stringify({ user: 'orch', loop: { enabled: true, interval_s: 600, min_interval_s: 120, max_interval_s: 3600, backoff: 'exp' } }))
  const savedCfg = process.env.COORD_CONFIG, savedUser = process.env.COORD_USER
  process.env.COORD_CONFIG = cfgPath
  delete process.env.COORD_USER
  try {
    const store = createStore({ sources: [{ type: 'gitfiles', id: 'local', root, default: true }], identity: 'orch' })
    const tools = makeTools(store, { profile: () => { const p = loadProfile(); return { identity: p.identity, mode: p.mode, persona: p.persona } } })

    // singleton: first claim wins, a second while fresh is busy
    assert.equal((await tools.loop_claim({ scope: 'tick' })).ok, true)
    assert.equal((await tools.loop_claim({ scope: 'tick' })).busy, true)

    // idle release → backoff sets a future next_due → next claim is "waiting"
    const rel = await tools.loop_release({ scope: 'tick', idle: true })
    assert.equal(rel.idle_streak, 1)
    assert.ok(rel.backoff_s >= 600)
    assert.equal((await tools.loop_claim({ scope: 'tick' })).waiting, true)

    // cursors are monotonic
    await tools.loop_ack({ task: 'local:t1', cursor: 5 })
    assert.equal((await tools.loop_ack({ task: 'local:t1', cursor: 3 })).cursor, 5)
    assert.equal((await tools.loop_ack({ task: 'local:t1', cursor: 8 })).cursor, 8)

    const st = await tools.loop_status()
    assert.equal(st.enabled, true)
    assert.equal(st.cursors['local:t1'], 8)
    assert.equal(st.idle_streak, 1)

    // kill switch: disable → tick claim is gated
    await fs.writeFile(cfgPath, JSON.stringify({ user: 'orch', loop: { enabled: false } }))
    assert.equal((await tools.loop_claim({ scope: 'tick' })).disabled, true)

    // inflight: a leased task is a fresh worker
    const { task } = await tools.post_task({ title: 'build it' })
    await tools.accept({ task })
    await tools.lease_acquire({ task, ttl_sec: 600, worker: 'w1' })
    const fl = await tools.inflight({ mine: true })
    assert.equal(fl.workers.length, 1)
    assert.equal(fl.workers[0].fresh, true)
  } finally {
    if (savedCfg === undefined) delete process.env.COORD_CONFIG; else process.env.COORD_CONFIG = savedCfg
    if (savedUser === undefined) delete process.env.COORD_USER; else process.env.COORD_USER = savedUser
  }
})
