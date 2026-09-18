#!/usr/bin/env node
// MCP stdio server for coord. Static imports → bundled to dist/server.mjs with
// esbuild (`npm run build`), so the shipped plugin has ZERO runtime dependencies
// and never runs `npm install`. All logic lives in src/tools.mjs; identity/mode/
// persona come from the persisted profile (src/config.mjs), resolved live so
// `set_profile` takes effect at once.

import { Server } from '@modelcontextprotocol/sdk/server/index.js'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js'
import { createStore } from './store.mjs'
import { makeTools } from './tools.mjs'
import { loadProfile } from './config.mjs'

const TOOLS = [
  { name: 'whoami', description: 'Who am I to coord — identity, mode, persona, and configured sources.', inputSchema: { type: 'object', properties: {} } },
  { name: 'set_profile', description: 'Persist your coord identity once (no more env vars). user = how you appear in the log; mode = attended|persona; persona = id for autonomous runs.', inputSchema: { type: 'object', properties: { user: { type: 'string' }, mode: { type: 'string', enum: ['attended', 'persona'] }, persona: { type: 'string' } } } },
  { name: 'configure', description: 'Where tasks live (Phase 1: git-files). Sources come from coord.config.json; the server re-reads it when the file changes.', inputSchema: { type: 'object', properties: { sources: { type: 'array', items: { type: 'object' } } } } },
  { name: 'init', description: 'Set up the shared coordination store for the CURRENT git repo: creates (or joins) an orphan `coord` branch as a separate worktree next to the repo, writes/merges coord.config.json, and PUSHES the coord branch to origin if a remote exists. Idempotent. Confirm with the user before calling. orchestrator:true also enables the autonomous loop config and returns the schedule lines.', inputSchema: { type: 'object', properties: { branch: { type: 'string', description: 'coord branch name (default "coord")' }, path: { type: 'string', description: 'worktree path (default ../<repo>-coord)' }, orchestrator: { type: 'boolean' }, interval: { type: 'number', description: 'loop interval in seconds (default 600)' } } } },
  { name: 'health', description: 'Health-check prerequisites: Node, identity, persona, and each configured source.', inputSchema: { type: 'object', properties: {} } },
  { name: 'post_task', description: 'Open a new task. Optionally pre-assign with assign_to.', inputSchema: { type: 'object', required: ['title'], properties: { title: { type: 'string' }, details: { type: 'string' }, needs: { type: 'array', items: { type: 'string' } }, assign_to: { type: 'string' } } } },
  { name: 'find_tasks', description: 'Discover tasks across all configured sources. Filter by status, tag (capability), or mine.', inputSchema: { type: 'object', properties: { status: { type: 'string' }, tag: { type: 'string' }, mine: { type: 'boolean' } } } },
  { name: 'accept', description: 'Accept a task — sets it in_progress and assigns it to you (the handshake commitment point).', inputSchema: { type: 'object', required: ['task'], properties: { task: { type: 'string' } } } },
  { name: 'complete_task', description: 'Close a task (status → done). Assignee or creator only. Refuses while a human question is open (needs_human) or another identity holds a live worker lease. Idempotent.', inputSchema: { type: 'object', required: ['task'], properties: { task: { type: 'string' }, message: { type: 'string' } } } },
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

// The store is rebuilt whenever the configured sources change (e.g. right after
// the `init` tool writes coord.config.json), so a new source applies immediately
// — no session restart. Identity/mode/persona are re-read on every call anyway.
let cur = { key: null, tools: null }
function currentTools() {
  const p = loadProfile()
  const key = JSON.stringify(p.sources ?? null)
  if (key !== cur.key) {
    const store = createStore({ sources: p.sources, identity: p.identity, mode: p.mode, persona: p.persona })
    cur = {
      key,
      tools: makeTools(store, {
        profile: () => {
          const q = loadProfile()
          return { identity: q.identity, mode: q.mode, persona: q.persona }
        },
      }),
    }
  }
  return cur.tools
}

const server = new Server({ name: 'coord-agent', version: '0.1.1' }, { capabilities: { tools: {} } })
server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: TOOLS }))
server.setRequestHandler(CallToolRequestSchema, async (req) => {
  try {
    const tools = currentTools()
    const fn = tools[req.params.name]
    if (!fn) return { isError: true, content: [{ type: 'text', text: `unknown tool: ${req.params.name}` }] }
    const result = await fn(req.params.arguments || {})
    return { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }] }
  } catch (e) {
    return { isError: true, content: [{ type: 'text', text: `error: ${e?.message || e}` }] }
  }
})

await server.connect(new StdioServerTransport())
