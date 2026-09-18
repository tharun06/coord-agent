#!/usr/bin/env node
// A tiny headless CLI over the coord tools — drive a machine without Claude.
// Reads identity/mode/persona from the persisted profile (env → project config →
// global profile → git), exactly like the MCP server.
//
//   node examples/cli.mjs whoami
//   node examples/cli.mjs set-profile user=pavan-mac
//   node examples/cli.mjs post  title="Add dark mode" needs=ui
//   node examples/cli.mjs find  status=open
//   node examples/cli.mjs accept task=local:t-…
//   node examples/cli.mjs log   task=local:t-… message="built it" kind=milestone
//   node examples/cli.mjs read  task=local:t-…
//   node examples/cli.mjs activity
//   node examples/cli.mjs health

import { createStore } from '../src/store.mjs'
import { makeTools } from '../src/tools.mjs'
import { loadProfile } from '../src/config.mjs'

function args(rest) {
  const o = {}
  for (const r of rest) {
    const i = r.indexOf('=')
    if (i < 0) continue
    const k = r.slice(0, i)
    let v = r.slice(i + 1)
    if (k === 'needs' || k === 'options') v = v.split(',').filter(Boolean)
    if (k === 'mine') v = v === 'true'
    if (k === 'after' || k === 'ttl_sec' || k === 'interval') v = Number(v)
    if (k === 'orchestrator') v = v === 'true'
    o[k] = v
  }
  return o
}

const [cmd, ...rest] = process.argv.slice(2)
const p0 = loadProfile()
const store = createStore({ sources: p0.sources, identity: p0.identity, mode: p0.mode, persona: p0.persona })
const tools = makeTools(store, { profile: () => { const p = loadProfile(); return { identity: p.identity, mode: p.mode, persona: p.persona } } })
const a = args(rest)

let out
switch (cmd) {
  case 'whoami': out = await tools.whoami(); break
  case 'set-profile': out = await tools.set_profile(a); break
  case 'post': out = await tools.post_task(a); break
  case 'find': out = await tools.find_tasks(a); break
  case 'accept': out = await tools.accept(a); break
  case 'complete': out = await tools.complete_task(a); break
  case 'init': out = await tools.init(a); break
  case 'log': out = await tools.log(a); break
  case 'read': out = await tools.read(a); break
  case 'activity': out = await tools.activity(a); break
  case 'health': out = await tools.health(); break
  case 'await-input': out = await tools.await_input(a); break
  case 'pending': out = await tools.pending_inputs(a); break
  case 'resolve': out = await tools.resolve_input(a); break
  case 'lease-acquire': out = await tools.lease_acquire(a); break
  case 'lease-renew': out = await tools.lease_renew(a); break
  case 'lease-release': out = await tools.lease_release(a); break
  default:
    console.error('usage: cli.mjs <whoami|set-profile|init|post|find|accept|complete|log|read|activity|health|await-input|pending|resolve|lease-acquire|lease-renew|lease-release> key=value …')
    process.exit(1)
}
console.log(JSON.stringify(out, null, 2))
