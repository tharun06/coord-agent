#!/usr/bin/env node
// MCP stdio server for coord.
//
// Self-bootstrapping: if the MCP SDK isn't installed yet, it installs it ONCE on
// first launch (logging only to stderr so the stdio JSON stream stays clean) — so
// you never have to run `npm install` yourself. After that this is a thin wrapper;
// all logic lives in src/tools.mjs. Identity/mode/persona come from the persisted
// profile (src/config.mjs), resolved live so `set_profile` takes effect at once.

import { existsSync } from 'node:fs'
import { execSync } from 'node:child_process'
import path from 'node:path'
import url from 'node:url'

const here = path.dirname(url.fileURLToPath(import.meta.url))
const root = path.join(here, '..')

if (!existsSync(path.join(root, 'node_modules', '@modelcontextprotocol', 'sdk'))) {
  console.error('coord: installing dependencies (one-time)…')
  try {
    execSync('npm install --no-audit --no-fund', { cwd: root, stdio: ['ignore', 2, 2] })
  } catch (e) {
    console.error('coord: auto-install failed —', e?.message || e)
    console.error('coord: run `npm install` in', root)
    process.exit(1)
  }
}

// Dynamic imports AFTER the dependency is guaranteed present.
const { Server } = await import('@modelcontextprotocol/sdk/server/index.js')
const { StdioServerTransport } = await import('@modelcontextprotocol/sdk/server/stdio.js')
const { CallToolRequestSchema, ListToolsRequestSchema } = await import('@modelcontextprotocol/sdk/types.js')
const { createStore } = await import('./store.mjs')
const { makeTools } = await import('./tools.mjs')
const { loadProfile } = await import('./config.mjs')

const TOOLS = [
  { name: 'whoami', description: 'Who am I to coord — identity, mode, persona, and configured sources.', inputSchema: { type: 'object', properties: {} } },
  { name: 'set_profile', description: 'Persist your coord identity once (no more env vars). user = how you appear in the log; mode = attended|persona; persona = id for autonomous runs.', inputSchema: { type: 'object', properties: { user: { type: 'string' }, mode: { type: 'string', enum: ['attended', 'persona'] }, persona: { type: 'string' } } } },
  { name: 'configure', description: 'Register where tasks live (Phase 1: git-files). The server reads sources from coord.config.json at startup.', inputSchema: { type: 'object', properties: { sources: { type: 'array', items: { type: 'object' } } } } },
  { name: 'health', description: 'Health-check prerequisites: Node, identity, persona, and each configured source.', inputSchema: { type: 'object', properties: {} } },
  { name: 'post_task', description: 'Open a new task. Optionally pre-assign with assign_to.', inputSchema: { type: 'object', required: ['title'], properties: { title: { type: 'string' }, details: { type: 'string' }, needs: { type: 'array', items: { type: 'string' } }, assign_to: { type: 'string' } } } },
  { name: 'find_tasks', description: 'Discover tasks across all configured sources. Filter by status, tag (capability), or mine.', inputSchema: { type: 'object', properties: { status: { type: 'string' }, tag: { type: 'string' }, mine: { type: 'boolean' } } } },
  { name: 'accept', description: 'Accept a task — sets it in_progress and assigns it to you (the handshake commitment point).', inputSchema: { type: 'object', required: ['task'], properties: { task: { type: 'string' } } } },
  { name: 'log', description: 'Append a progress/message entry. as: "user" (attended) or "agent" (autonomous).', inputSchema: { type: 'object', required: ['task', 'message'], properties: { task: { type: 'string' }, message: { type: 'string' }, kind: { type: 'string', enum: ['note', 'milestone', 'blocked', 'review', 'message', 'done'] }, as: { type: 'string', enum: ['user', 'agent'] } } } },
  { name: 'read', description: 'Read a task thread oldest→newest. Pass after=<cursor> to get only newer entries.', inputSchema: { type: 'object', required: ['task'], properties: { task: { type: 'string' }, after: { type: 'number' } } } },
  { name: 'activity', description: 'Recently-touched tasks across all sources — where work is going on, and who is on it.', inputSchema: { type: 'object', properties: { limit: { type: 'number' } } } },

  { name: 'await_input', description: 'Park a task for a human and WAIT (status→needs_human) — never guess on something critical/ambiguous. Append a structured question; idempotent on an open ask.', inputSchema: { type: 'object', required: ['task', 'question'], properties: { task: { type: 'string' }, question: { type: 'string' }, why: { type: 'string' }, trigger: { type: 'string', enum: ['explicit_blocked', 'low_confidence', 'irreversible', 'policy_gated'] }, options: { type: 'array', items: { type: 'string' } }, recommend: { type: 'string' }, recommend_why: { type: 'string' } } } },
  { name: 'pending_inputs', description: 'The human inbox — every needs_human task with its open question, age, and what it is waiting on.', inputSchema: { type: 'object', properties: { mine: { type: 'boolean' }, assignee: { type: 'string' }, source: { type: 'string' } } } },
  { name: 'resolve_input', description: 'Answer a parked question (as the human) and resume the task (in_progress, or open/done). Rejects a stale/duplicate answer.', inputSchema: { type: 'object', required: ['task', 'answer'], properties: { task: { type: 'string' }, answer: { type: 'string' }, ask: { type: 'string' }, note: { type: 'string' }, then: { type: 'string', enum: ['in_progress', 'open', 'done'] } } } },

  { name: 'lease_acquire', description: 'Claim a task for ONE sub-agent worker (ttl + fencing token). Returns {busy} if a fresh lease exists — prevents double-spawn across ticks/machines.', inputSchema: { type: 'object', required: ['task'], properties: { task: { type: 'string' }, ttl_sec: { type: 'number' }, worker: { type: 'string' } } } },
  { name: 'lease_renew', description: 'Heartbeat a live lease (bump expiry) while a long sub-agent runs. Token-gated; no log entry.', inputSchema: { type: 'object', required: ['task', 'token'], properties: { task: { type: 'string' }, token: { type: 'string' }, ttl_sec: { type: 'number' } } } },
  { name: 'lease_release', description: 'Finish a worker: clear the lease, append the outcome (done|review|blocked), set status. Token-gated + idempotent.', inputSchema: { type: 'object', required: ['task'], properties: { task: { type: 'string' }, token: { type: 'string' }, outcome: { type: 'string', enum: ['done', 'review', 'blocked'] }, message: { type: 'string' } } } },

  { name: 'loop_claim', description: 'Take the singleton tick lease for a self-pacing loop (scope:tick) — returns {busy}/{waiting}/{disabled} if another tick runs, a human is attended, the next-due time is in the future, or the loop is off. scope:attended suppresses ticks while a human works.', inputSchema: { type: 'object', properties: { scope: { type: 'string', enum: ['tick', 'attended'] }, ttl_s: { type: 'number' } } } },
  { name: 'loop_ack', description: 'Persist a per-task cursor AFTER the action is logged (monotonic) so the next tick never re-handles it.', inputSchema: { type: 'object', required: ['task', 'cursor'], properties: { task: { type: 'string' }, cursor: { type: 'number' } } } },
  { name: 'loop_release', description: 'End the tick: drop the lease and compute the next-due time. idle:true decays the cadence toward max_interval (exponential backoff).', inputSchema: { type: 'object', properties: { scope: { type: 'string' }, idle: { type: 'boolean' } } } },
  { name: 'loop_status', description: 'Read-only loop state — enabled, mode, interval, next_due, idle streak, leases, cursors, recent ticks, stop.', inputSchema: { type: 'object', properties: {} } },
  { name: 'inflight', description: 'In-flight sub-agent registry, derived from coord (crash-safe). fresh:false = stale lease (reapable / re-dispatchable).', inputSchema: { type: 'object', properties: { mine: { type: 'boolean' } } } },
]

const p0 = loadProfile()
const store = createStore({ sources: p0.sources, identity: p0.identity, mode: p0.mode, persona: p0.persona })
const tools = makeTools(store, {
  profile: () => {
    const p = loadProfile()
    return { identity: p.identity, mode: p.mode, persona: p.persona }
  },
})

const server = new Server({ name: 'agent-coord', version: '0.1.0' }, { capabilities: { tools: {} } })
server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: TOOLS }))
server.setRequestHandler(CallToolRequestSchema, async (req) => {
  const fn = tools[req.params.name]
  if (!fn) return { isError: true, content: [{ type: 'text', text: `unknown tool: ${req.params.name}` }] }
  try {
    const result = await fn(req.params.arguments || {})
    return { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }] }
  } catch (e) {
    return { isError: true, content: [{ type: 'text', text: `error: ${e?.message || e}` }] }
  }
})

await server.connect(new StdioServerTransport())
