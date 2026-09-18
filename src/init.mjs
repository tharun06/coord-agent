#!/usr/bin/env node
// CLI wrapper for `coord init` (dev clones: `npm run init`). Plugin users get the
// same logic via the `init` MCP tool. See src/initlib.mjs.
//
//   npm run init                       # orphan branch "coord", worktree at ../<repo>-coord
//   npm run init -- --branch x         # custom branch name
//   npm run init -- --path /abs        # custom worktree path
//   npm run init -- --orchestrator [--interval 600]   # also enable the autonomous loop

import { runInit } from './initlib.mjs'

const argv = process.argv.slice(2)
function flag(name, def = null) {
  const i = argv.indexOf(`--${name}`)
  if (i < 0) return def
  const v = argv[i + 1]
  return !v || v.startsWith('--') ? true : v
}

const r = await runInit({
  cwd: process.cwd(),
  branch: flag('branch', 'coord') === true ? 'coord' : flag('branch', 'coord'),
  path: flag('path'),
  orchestrator: !!flag('orchestrator'),
  interval: Number(flag('interval', 600)) || 600,
})

if (r.error) {
  for (const s of r.steps || []) console.log(s)
  console.error(r.message)
  process.exit(1)
}
for (const s of r.steps) console.log(s)
if (r.schedule) {
  console.log('\n• loop enabled (orchestrator persona). Schedule the tick:')
  console.log(`    headless cron:  ${r.schedule.cron}`)
  console.log(`    in a session:   ${r.schedule.session}`)
  console.log(`  ${r.schedule.hint}`)
}
console.log('\nDone.')
for (const w of r.warnings) console.log(w)
