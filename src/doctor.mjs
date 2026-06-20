#!/usr/bin/env node
// `npm run doctor` — verify prerequisites before running the server.
// Exit 0 = healthy, 1 = a blocking (fail) check. Warnings don't block.

import { checkHealth } from './health.mjs'
import { loadProfile } from './config.mjs'

const p = loadProfile()
const { ok, checks } = await checkHealth({ sources: p.sources, identity: p.identity, mode: p.mode, persona: p.persona })

const icon = (s) => (s === 'ok' ? '✓' : s === 'warn' ? '!' : '✗')
console.log('agent-coord health\n')
console.log(`  identity "${p.identity}" (from ${p.identitySource})\n`)
for (const c of checks) console.log(`  ${icon(c.severity)} ${c.name.padEnd(16)} ${c.detail}`)
console.log(ok ? '\nhealthy — ready to run.' : '\nNOT healthy — fix the ✗ item(s) above.')
process.exit(ok ? 0 : 1)
