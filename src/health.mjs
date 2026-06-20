// Health check shared by the CLI doctor (src/doctor.mjs) and the `coord.health`
// MCP tool. Reports prerequisites per phase: Phase-1 git-files needs only Node +
// a writable folder; a future github source needs `gh` auth or a PAT.

import { promises as fs } from 'node:fs'
import path from 'node:path'
import { execSync } from 'node:child_process'
import { loadPersona } from './persona.mjs'

async function probeGitfiles(root) {
  const tasksDir = path.join(root || 'coord', 'tasks')
  try {
    await fs.mkdir(tasksDir, { recursive: true })
    const probe = path.join(tasksDir, '.health-probe')
    await fs.writeFile(probe, 'ok')
    await fs.rm(probe)
    return { ok: true, detail: `writable (${tasksDir})` }
  } catch (e) {
    return { ok: false, detail: `NOT writable (${tasksDir}: ${e.code || e.message})` }
  }
}

function ghStatus() {
  let present = false
  try { execSync('command -v gh', { stdio: 'ignore' }); present = true } catch {}
  let authed = false
  if (present) { try { execSync('gh auth status', { stdio: 'ignore' }); authed = true } catch {} }
  const token = !!(process.env.COORD_GITHUB_TOKEN || process.env.GH_TOKEN || process.env.GITHUB_TOKEN)
  return { present, authed, token }
}

export async function checkHealth({
  sources = [{ type: 'gitfiles', id: 'local', root: 'coord', default: true }],
  identity = 'user',
  mode = 'attended',
  persona = null,
} = {}) {
  const checks = []
  const add = (name, severity, detail) => checks.push({ name, ok: severity !== 'fail', severity, detail })

  const major = Number(process.versions.node.split('.')[0])
  add('node', major >= 18 ? 'ok' : 'fail', `v${process.versions.node} (need >= 18)`)

  let sdk = false
  try { await import('@modelcontextprotocol/sdk/server/index.js'); sdk = true } catch {}
  add('mcp-sdk', sdk ? 'ok' : 'warn', sdk ? 'installed' : 'not yet installed — the server auto-installs it on first launch (no manual npm install)')

  const named = identity && identity !== 'user'
  add('identity', named ? 'ok' : 'warn', named ? `acting as "${identity}"` : 'defaulting to "user" — set COORD_USER or `git config user.name`')

  if (mode === 'persona') {
    const p = await loadPersona(persona)
    const found = p && !p.missing
    add('persona', found ? 'ok' : 'warn',
      found ? `"${p.id}" loaded (${p.capabilities.length ? p.capabilities.join(', ') : 'no caps'})`
            : `persona "${persona || '(unset)'}" not found — add personas/${persona || '<id>'}.md`)
  }

  for (const s of sources && sources.length ? sources : [{ type: 'gitfiles', id: 'local', root: 'coord' }]) {
    const label = `source:${s.id || s.type}`
    if (s.type === 'gitfiles') {
      const r = await probeGitfiles(s.root)
      let extra = ' · sharing uses your own git remote auth (no token)'
      if (s.sync?.enabled) {
        try {
          const b = execSync(`git -C "${s.root}" rev-parse --abbrev-ref HEAD`, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim()
          extra = b === s.sync.branch
            ? ` · synced worktree on "${b}"`
            : ` · WARNING on branch "${b}", expected "${s.sync.branch}"`
        } catch {
          r.ok = false
          extra = ' · sync enabled but root is not a git worktree — run `npm run init`'
        }
      }
      add(label, r.ok ? 'ok' : 'fail', `gitfiles · ${r.detail}${extra}`)
    } else if (s.type === 'github') {
      const g = ghStatus()
      const ok = g.authed || g.token
      add(label, ok ? 'ok' : 'warn',
        `github · gh ${g.present ? 'present' : 'NOT installed'}, ${g.authed ? 'authenticated' : 'not authed'}${g.token ? ', token env set' : ''} — needs \`gh auth login\` OR a PAT (repo + issues). [adapter lands in Phase 3]`)
    } else if (s.type === 'jira') {
      add(label, 'warn', 'jira · out of scope for the MVP')
    } else {
      add(label, 'fail', `unknown source type "${s.type}"`)
    }
  }

  return { ok: checks.every((c) => c.severity !== 'fail'), checks }
}
