#!/usr/bin/env node
// SessionStart hook: inject the current coord context (identity, mode, my open
// work) so the agent works "using coord" without being re-told. Emits the
// SessionStart additionalContext payload on stdout. Never throws — on any error
// it degrades to a one-line notice so it can't break session start.

import { execSync } from 'node:child_process'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { createStore } from '../src/store.mjs'
import { makeTools } from '../src/tools.mjs'
import { loadPersona } from '../src/persona.mjs'

function identity() {
  if (process.env.COORD_USER) return process.env.COORD_USER
  try {
    return execSync('git config user.name', { encoding: 'utf8' }).trim() || 'user'
  } catch {
    return 'user'
  }
}

async function loadConfig() {
  const p = process.env.COORD_CONFIG || path.join(process.cwd(), 'coord.config.json')
  try {
    return JSON.parse(await fs.readFile(p, 'utf8'))
  } catch {
    return {}
  }
}

async function main() {
  let ctx
  try {
    const cfg = await loadConfig()
    const me = identity()
    const mode = process.env.COORD_MODE || cfg.mode || 'attended'
    const persona = process.env.COORD_PERSONA || cfg.persona || null
    const tools = makeTools(createStore({ sources: cfg.sources, identity: me, mode, persona }))
    const mine = (await tools.find_tasks({ mine: true })).tasks
    const open = (await tools.find_tasks({ status: 'open' })).tasks
    const fmt = (t) => `${t.task} [${t.status}] ${t.title}`

    let standing = ''
    if (mode === 'persona' && persona) {
      const p = await loadPersona(persona)
      standing = p && !p.missing
        ? `\nStanding job (persona "${p.id}"):\n${p.standingPrompt}`
        : `\n(persona "${persona}" selected but personas/${persona}.md was not found)`
    }

    ctx = [
      `Agent Coord is active. You are "${me}" (mode: ${mode}${persona ? `, persona: ${persona}` : ''}).`,
      `Coordinate via the coord.* MCP tools. Loop: find_tasks → accept → log → read(after=cursor).`,
      `Your tasks (created or assigned): ${mine.length ? mine.map(fmt).join('; ') : 'none'}.`,
      `Open & unclaimed: ${open.length ? open.map((t) => `${t.task} ${t.title}`).join('; ') : 'none'}.`,
    ].join('\n') + standing
  } catch (e) {
    ctx = `Agent Coord active (context load skipped: ${e?.message || e}).`
  }
  process.stdout.write(
    JSON.stringify({ hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext: ctx } })
  )
}

main()
