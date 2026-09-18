// Core of `coord init` as a function — shared by the CLI (src/init.mjs) and the
// `init` MCP tool, so plugin users (who have no `npm run init`) can set up the
// common ground from inside Claude.
//
// Creates (or joins) an orphan `coord` branch checked out as a SEPARATE worktree
// (sibling of the repo). Your code worktrees stay on their PR branches;
// coordination commits go only to the `coord` branch — `main` is never touched.
// Writes coord.config.json (absolute root + sync) at the repo root, MERGING into
// any existing file (other keys and other sources are preserved), so it is safe
// to run repeatedly.

import { execFileSync } from 'node:child_process'
import { promises as fs } from 'node:fs'
import path from 'node:path'

function tryGit(args, opts = {}) {
  try {
    return { ok: true, out: execFileSync('git', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], ...opts }).trim() }
  } catch (e) {
    return { ok: false, error: (e.stderr || e.message || '').toString().trim() }
  }
}

async function exists(p) {
  try { await fs.access(p); return true } catch { return false }
}

export async function runInit({ cwd = process.cwd(), branch = 'coord', path: wtArg = null, orchestrator = false, interval = 600 } = {}) {
  const steps = []
  const warnings = []

  const top = tryGit(['rev-parse', '--show-toplevel'], { cwd })
  if (!top.ok) {
    return { error: 'not_a_git_repo', message: 'Not inside a git repository. Run this from the repo you want to coordinate in.' }
  }
  const repoRoot = top.out
  const repoName = path.basename(repoRoot)
  const wtPath = path.resolve(typeof wtArg === 'string' && wtArg ? wtArg : path.join(repoRoot, '..', `${repoName}-coord`))
  const remotes = (tryGit(['-C', repoRoot, 'remote']).out || '').split('\n').filter(Boolean)
  const remote = remotes.includes('origin') ? 'origin' : null

  steps.push(`coord init → orphan branch "${branch}", worktree at ${wtPath}`)

  if (await exists(wtPath)) {
    steps.push('• worktree path already exists — reusing')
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
      steps.push(`• attached existing local "${branch}" branch as a worktree`)
    } else if (remoteHas) {
      // MACHINE 2+ joins the common ground that already exists on the remote.
      r = tryGit(['-C', repoRoot, 'worktree', 'add', '--track', '-b', branch, wtPath, `${remote}/${branch}`])
      steps.push(`• joined existing common ground "${remote}/${branch}" as a worktree`)
    } else {
      // MACHINE 1 creates a fresh orphan branch via a detached worktree, then empties it.
      const d = tryGit(['-C', repoRoot, 'worktree', 'add', '--detach', wtPath])
      if (!d.ok) return { error: 'worktree_failed', message: `worktree add --detach failed: ${d.error}`, steps }
      tryGit(['-C', wtPath, 'checkout', '--orphan', branch])
      tryGit(['-C', wtPath, 'rm', '-rf', '.'])
      tryGit(['-C', wtPath, 'clean', '-fd'])
      steps.push(`• created orphan "${branch}" branch (no shared history with main)`)
    }
    if (!r.ok) return { error: 'worktree_failed', message: `worktree add failed: ${r.error}`, steps }
  }

  // Seed the store.
  await fs.mkdir(path.join(wtPath, 'tasks'), { recursive: true })
  await fs.writeFile(path.join(wtPath, 'tasks', '.gitkeep'), '')
  await fs.writeFile(path.join(wtPath, 'README.md'),
    '# coord store\n\nAgent Coord coordination state (orphan branch — not code).\nManaged by the `coord` MCP. Do not put source code here.\n')
  await fs.writeFile(path.join(wtPath, '.gitattributes'), 'tasks/*.json merge=union\n')
  tryGit(['-C', wtPath, 'add', '-A'])
  const committed = tryGit(['-C', wtPath, 'commit', '-m', 'coord: init store'])
  steps.push(committed.ok ? '• seeded + committed coord store' : '• store already seeded (nothing to commit)')

  let pushed = null
  if (remote) {
    const p = tryGit(['-C', wtPath, 'push', '-u', remote, branch])
    pushed = p.ok
    steps.push(p.ok ? `• pushed "${branch}" to ${remote}` : `• push skipped/failed: ${p.error}`)
  } else {
    steps.push('• no "origin" remote — created locally only (add a remote + push to share across machines)')
  }

  // Write the config at the repo root: ABSOLUTE root + sync. MERGE into any
  // existing file so user/gates/other sources survive a re-run.
  const cfgPath = path.join(repoRoot, 'coord.config.json')
  let cfg = {}
  try { cfg = JSON.parse(await fs.readFile(cfgPath, 'utf8')) } catch { cfg = {} }
  const source = { id: 'local', type: 'gitfiles', root: wtPath, default: true, sync: { enabled: true, remote: remote || 'origin', branch } }
  cfg.sources = [source, ...(Array.isArray(cfg.sources) ? cfg.sources.filter((s) => s && s.id !== 'local') : [])]

  const iv = Number(interval) || 600
  let schedule
  if (orchestrator) {
    cfg.mode = 'persona'
    cfg.persona = 'orchestrator'
    cfg.loop = { enabled: true, runner: 'cron', interval_s: iv }
    cfg.dispatch = cfg.dispatch || { max_inflight: 3, lease_ttl_sec: 600, worker_cmd: 'claude -p' }
    cfg.gates = cfg.gates || { deny: [], needs: [], paths: [] }
    const mins = Math.max(1, Math.round(iv / 60))
    schedule = {
      cron: `*/${mins} * * * *  cd ${repoRoot} && claude -p "/coord-agent:coord-tick"`,
      session: `/loop ${mins}m /coord-agent:coord-tick`,
      hint: 'You schedule this yourself. If a headless run is denied permission for coord tools, add: --allowedTools mcp__plugin_coord-agent_coord',
    }
  }
  await fs.writeFile(cfgPath, JSON.stringify(cfg, null, 2) + '\n')
  steps.push(`• wrote ${cfgPath}`)

  const realCwd = await fs.realpath(cwd).catch(() => cwd)
  const realRoot = await fs.realpath(repoRoot).catch(() => repoRoot)
  if (realCwd !== realRoot) {
    warnings.push(`Config was written to the repo root (${repoRoot}) but coord reads coord.config.json from the directory Claude was started in (${cwd}). Start Claude from the repo root for it to apply.`)
  }
  warnings.push('coord.config.json holds a machine-specific absolute path — add it to your repo .gitignore.')
  if (!remote) warnings.push('To share across machines: add an origin remote and push the coord branch.')

  return {
    ok: true, steps, repo_root: repoRoot, worktree: wtPath, branch, remote, pushed,
    config_path: cfgPath, warnings, ...(schedule ? { schedule } : {}),
  }
}
