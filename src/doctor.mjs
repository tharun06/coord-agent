#!/usr/bin/env node
// `npm run doctor` — verify prerequisites before running the server.
// Exit 0 = healthy, 1 = a blocking (fail) check. Warnings don't block.

import { execSync } from 'node:child_process'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { checkHealth } from './health.mjs'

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

const cfg = await loadConfig()
const mode = process.env.COORD_MODE || cfg.mode || 'attended'
const persona = process.env.COORD_PERSONA || cfg.persona || null
const { ok, checks } = await checkHealth({ sources: cfg.sources, identity: identity(), mode, persona })

const icon = (s) => (s === 'ok' ? '✓' : s === 'warn' ? '!' : '✗')
console.log('agent-coord health\n')
for (const c of checks) console.log(`  ${icon(c.severity)} ${c.name.padEnd(16)} ${c.detail}`)
console.log(ok ? '\nhealthy — ready to run.' : '\nNOT healthy — fix the ✗ item(s) above.')
process.exit(ok ? 0 : 1)
