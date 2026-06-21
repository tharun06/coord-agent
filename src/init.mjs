#!/usr/bin/env node
// `npm run init` — create the COMMON GROUND for coordination.
//
// Default model: an orphan `coord` branch checked out as a SEPARATE worktree at a
// fixed path (sibling of the repo). Your code worktrees stay on their PR branches;
// coordination commits go only to the `coord` branch — `main` is never touched.
// Writes coord.config.json with an ABSOLUTE root + sync settings.
//
//   npm run init                 # orphan branch "coord", worktree at ../<repo>-coord
//   npm run init -- --branch x    # custom branch name
//   npm run init -- --path /abs   # custom worktree path

import { execFileSync } from 'node:child_process'
import { promises as fs } from 'node:fs'
import path from 'node:path'

function tryGit(args, opts = {}) {
  try {
    return { ok: true, out: execFileSync('git', args, { encoding: 'utf8', ...opts }).trim() }
  } catch (e) {
    return { ok: false, error: (e.stderr || e.message || '').toString().trim() }
  }
}

const argv = process.argv.slice(2)
function flag(name, def = null) {
  const i = argv.indexOf(`--${name}`)
  if (i < 0) return def
  const v = argv[i + 1]
  return !v || v.startsWith('--') ? true : v
}

async function exists(p) {
  try { await fs.access(p); return true } catch { return false }
}

const branch = flag('branch', 'coord')

const top = tryGit(['rev-parse', '--show-toplevel'])
if (!top.ok) {
  console.error('Not inside a git repository. Run this from the repo you want to coordinate in.')
  process.exit(1)
}
const repoRoot = top.out
const repoName = path.basename(repoRoot)
const wtPath = path.resolve(flag('path', path.join(repoRoot, '..', `${repoName}-coord`)))
const remotes = (tryGit(['-C', repoRoot, 'remote']).out || '').split('\n').filter(Boolean)
const remote = remotes.includes('origin') ? 'origin' : null

console.log(`coord init → orphan branch "${branch}", worktree at ${wtPath}`)

if (await exists(wtPath)) {
  console.log('• worktree path already exists — reusing')
} else {
  const localHas = tryGit(['-C', repoRoot, 'rev-parse', '--verify', '--quiet', `refs/heads/${branch}`]).ok
  let remoteHas = false
  if (remote) {
    tryGit(['-C', repoRoot, 'fetch', remote, '--quiet']) // update remote-tracking refs
    remoteHas = tryGit(['-C', repoRoot, 'rev-parse', '--verify', '--quiet', `refs/remotes/${remote}/${branch}`]).ok
  }
  let r = { ok: true }
  if (localHas) {
    r = tryGit(['-C', repoRoot, 'worktree', 'add', wtPath, branch])
    console.log(`• attached existing local "${branch}" branch as a worktree`)
  } else if (remoteHas) {
    // MACHINE 2+ joins the common ground that already exists on the remote.
    r = tryGit(['-C', repoRoot, 'worktree', 'add', '--track', '-b', branch, wtPath, `${remote}/${branch}`])
    console.log(`• joined existing common ground "${remote}/${branch}" as a worktree`)
  } else {
    // MACHINE 1 creates a fresh orphan branch via a detached worktree, then empties it.
    const d = tryGit(['-C', repoRoot, 'worktree', 'add', '--detach', wtPath])
    if (!d.ok) { console.error('worktree add --detach failed:', d.error); process.exit(1) }
    tryGit(['-C', wtPath, 'checkout', '--orphan', branch])
    tryGit(['-C', wtPath, 'rm', '-rf', '.'])
    tryGit(['-C', wtPath, 'clean', '-fd'])
    console.log(`• created orphan "${branch}" branch (no shared history with main)`)
  }
  if (!r.ok) { console.error('worktree add failed:', r.error); process.exit(1) }
}

// Seed the store.
await fs.mkdir(path.join(wtPath, 'tasks'), { recursive: true })
await fs.writeFile(path.join(wtPath, 'tasks', '.gitkeep'), '')
await fs.writeFile(path.join(wtPath, 'README.md'),
  '# coord store\n\nAgent Coord coordination state (orphan branch — not code).\nManaged by the `coord` MCP. Do not put source code here.\n')
await fs.writeFile(path.join(wtPath, '.gitattributes'), 'tasks/*.json merge=union\n')
tryGit(['-C', wtPath, 'add', '-A'])
const committed = tryGit(['-C', wtPath, 'commit', '-m', 'coord: init store'])
console.log(committed.ok ? '• seeded + committed coord store' : '• store already seeded (nothing to commit)')

if (remote) {
  const p = tryGit(['-C', wtPath, 'push', '-u', remote, branch])
  console.log(p.ok ? `• pushed "${branch}" to ${remote}` : `• push skipped/failed: ${p.error}`)
} else {
  console.log('• no "origin" remote — created locally only (add a remote + push to share across machines)')
}

// Write the config at the repo root with an ABSOLUTE root (the fix) + sync.
const cfg = {
  sources: [
    { id: 'local', type: 'gitfiles', root: wtPath, default: true, sync: { enabled: true, remote: remote || 'origin', branch } },
  ],
}
// Opt-in loop: --orchestrator sets this clone up as a long-running loop runner.
const interval = Number(flag('interval', 600)) || 600
if (flag('orchestrator')) {
  cfg.mode = 'persona'
  cfg.persona = 'orchestrator'
  cfg.loop = { enabled: true, runner: 'cron', interval_s: interval }
  cfg.dispatch = { max_inflight: 3, lease_ttl_sec: 600, worker_cmd: 'claude -p' }
  cfg.gates = { deny: [], needs: [], paths: [] }
}
const cfgPath = path.join(repoRoot, 'coord.config.json')
await fs.writeFile(cfgPath, JSON.stringify(cfg, null, 2) + '\n')
console.log(`• wrote ${cfgPath}`)

if (cfg.loop?.enabled) {
  const mins = Math.max(1, Math.round(interval / 60))
  console.log(`\n• loop enabled (orchestrator persona). Schedule the tick:`)
  console.log(`    headless cron:  */${mins} * * * *  cd ${repoRoot} && claude -p "/coord-tick"`)
  console.log(`    in a session:   /loop ${mins}m /coord-tick`)
  console.log(`  (or ask the coord-setup skill to schedule it). Configure gates in coord.config.json.`)
}

console.log('\nDone. The MCP server reads coord.config.json at startup.')
console.log('coord.config.json holds a machine-specific absolute path — add it to your repo .gitignore.')
if (!remote) console.log('To share across machines: add an origin remote to the coord worktree and re-run, or push the branch.')
