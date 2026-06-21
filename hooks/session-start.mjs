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
    const pending = (await tools.pending_inputs({ mine: true })).pending
    const fmt = (t) => `${t.task} [${t.status}] ${t.title}`

    let gate = ''
    if (pending.length) {
      gate = '\n⛔ NEEDS YOU — parked questions waiting on your answer:\n' + pending.map((p) =>
        `  • ${p.task} "${p.title}" — ${p.ask.question}` +
        (p.ask.options ? ` [${p.ask.options.join(' · ')}]` : '') +
        (p.ask.recommend ? ` (recommend: ${p.ask.recommend})` : '') +
        `\n    answer: coord.resolve_input(task:"${p.task}", answer:"…")`
      ).join('\n')
    }
    let loopLine = ''
    if (p.loop?.enabled) {
      try { await tools.loop_claim({ scope: 'attended', ttl_s: 3600 }) } catch {} // suppress ticks while you're here
      const st = await tools.loop_status()
      loopLine = `\nLoop: ${st.runner}, every ${st.interval_s}s (run the coord-tick skill each tick); idle_streak ${st.idle_streak}. Ticks are suppressed while you're attended.`
      const fl = (await tools.inflight({ mine: true })).workers
      if (fl.length) loopLine += `\nIn flight (yours): ${fl.map((w) => `${w.task}${w.fresh ? '' : ' (stale→reap)'}`).join(', ')}.`
    }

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
    ].join('\n') + loopLine + gate + standing
  } catch (e) {
    ctx = `Agent Coord active (context load skipped: ${e?.message || e}).`
  }
  process.stdout.write(
    JSON.stringify({ hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext: ctx } })
  )
}

main()
