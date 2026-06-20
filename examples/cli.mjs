#!/usr/bin/env node
// A tiny headless CLI over the coord tools — drive a machine without Claude.
// Reads identity (COORD_USER / git), config (COORD_CONFIG / ./coord.config.json),
// and mode/persona from env, exactly like the MCP server does.
//
//   node examples/cli.mjs post  title="Add dark mode" needs=ui
//   node examples/cli.mjs find  status=open
//   node examples/cli.mjs accept task=local:t-…
//   node examples/cli.mjs log   task=local:t-… message="built it" kind=milestone
//   node examples/cli.mjs read  task=local:t-…
//   node examples/cli.mjs activity
//   node examples/cli.mjs health

import { promises as fs } from 'node:fs'
import path from 'node:path'
import { execSync } from 'node:child_process'
import { createStore } from '../src/store.mjs'
import { makeTools } from '../src/tools.mjs'

function identity() {
  if (process.env.COORD_USER) return process.env.COORD_USER
  try { return execSync('git config user.name', { encoding: 'utf8' }).trim() || 'user' } catch { return 'user' }
}
async function loadConfig() {
  const p = process.env.COORD_CONFIG || path.join(process.cwd(), 'coord.config.json')
  try { return JSON.parse(await fs.readFile(p, 'utf8')) } catch { return {} }
}
function args(rest) {
  const o = {}
  for (const r of rest) {
    const i = r.indexOf('=')
    if (i < 0) continue
    const k = r.slice(0, i)
    let v = r.slice(i + 1)
    if (k === 'needs') v = v.split(',').filter(Boolean)
    if (k === 'mine') v = v === 'true'
    if (k === 'after') v = Number(v)
    o[k] = v
  }
  return o
}

const [cmd, ...rest] = process.argv.slice(2)
const cfg = await loadConfig()
const a = args(rest)
const store = createStore({
  sources: cfg.sources,
  identity: identity(),
  mode: process.env.COORD_MODE || cfg.mode || 'attended',
  persona: process.env.COORD_PERSONA || cfg.persona || null,
})
const tools = makeTools(store)

let out
switch (cmd) {
  case 'post': out = await tools.post_task(a); break
  case 'find': out = await tools.find_tasks(a); break
  case 'accept': out = await tools.accept(a); break
  case 'log': out = await tools.log(a); break
  case 'read': out = await tools.read(a); break
  case 'activity': out = await tools.activity(a); break
  case 'health': out = await tools.health(); break
  default:
    console.error('usage: cli.mjs <post|find|accept|log|read|activity|health> key=value …')
    process.exit(1)
}
console.log(JSON.stringify(out, null, 2))
