#!/usr/bin/env node
// SessionStart hook: inject the current coord context (identity, mode, my open
// work) so the agent works "using coord" without being re-told. Emits the
// SessionStart additionalContext payload on stdout. Never throws — on any error
// it degrades to a one-line notice so it can't break session start.

import { createStore } from '../src/store.mjs'
import { makeTools } from '../src/tools.mjs'
import { loadProfile } from '../src/config.mjs'
import { loadPersona } from '../src/persona.mjs'

async function main() {
  let ctx
  try {
    const p = loadProfile()
    const store = createStore({ sources: p.sources, identity: p.identity, mode: p.mode, persona: p.persona })
    const tools = makeTools(store)
    const mine = (await tools.find_tasks({ mine: true })).tasks
    const open = (await tools.find_tasks({ status: 'open' })).tasks
    const fmt = (t) => `${t.task} [${t.status}] ${t.title}`

    let standing = ''
    if (p.mode === 'persona' && p.persona) {
      const persona = await loadPersona(p.persona)
      standing = persona && !persona.missing
        ? `\nStanding job (persona "${persona.id}"):\n${persona.standingPrompt}`
        : `\n(persona "${p.persona}" selected but personas/${p.persona}.md was not found)`
    }

    ctx = [
      `Agent Coord is active. You are "${p.identity}" (from ${p.identitySource}; mode: ${p.mode}${p.persona ? `, persona: ${p.persona}` : ''}).`,
      `Coordinate via the coord.* MCP tools. Loop: find_tasks → accept → log → read(after=cursor).`,
      `Not set up yet? run the coord-setup skill, or coord.set_profile(user: "you").`,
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
