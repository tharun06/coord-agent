// Verifies the persisted profile: set_profile writes the global config, whoami
// reflects it live, and writes are attributed to the configured identity.

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createStore } from '../src/store.mjs'
import { makeTools } from '../src/tools.mjs'
import { loadProfile } from '../src/config.mjs'

test('set_profile persists identity; whoami + writes reflect it live', async () => {
  const xdg = await fs.mkdtemp(path.join(os.tmpdir(), 'coord-xdg-'))
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'coord-store-'))
  const savedXdg = process.env.XDG_CONFIG_HOME
  const savedUser = process.env.COORD_USER
  const savedCfg = process.env.COORD_CONFIG
  process.env.XDG_CONFIG_HOME = xdg
  delete process.env.COORD_USER // ensure env doesn't override the profile
  process.env.COORD_CONFIG = path.join(root, 'no-project-config.json')
  try {
    const store = createStore({ sources: [{ type: 'gitfiles', id: 'local', root, default: true }], identity: 'fallback' })
    const tools = makeTools(store, {
      profile: () => { const p = loadProfile(); return { identity: p.identity, mode: p.mode, persona: p.persona } },
    })

    const saved = await tools.set_profile({ user: 'pavan-mac' })
    assert.equal(saved.ok, true)
    assert.equal(saved.profile.user, 'pavan-mac')

    const who = await tools.whoami()
    assert.equal(who.identity, 'pavan-mac') // live — no restart

    const { task } = await tools.post_task({ title: 'persisted-identity task' })
    const r = await tools.read({ task })
    assert.equal(r.entries[0].author.user, 'pavan-mac') // write attributed to the saved identity
  } finally {
    if (savedXdg === undefined) delete process.env.XDG_CONFIG_HOME; else process.env.XDG_CONFIG_HOME = savedXdg
    if (savedUser === undefined) delete process.env.COORD_USER; else process.env.COORD_USER = savedUser
    if (savedCfg === undefined) delete process.env.COORD_CONFIG; else process.env.COORD_CONFIG = savedCfg
  }
})
