// Identity & settings resolution + a persisted profile, so COORD_USER (and mode /
// persona / sources) are configured ONCE instead of passed as env every time.
//
// Resolution order (most specific wins):
//   env  →  project coord.config.json  →  global ~/.config/agent-coord/config.json
//        →  git config user.name  →  "user"

import { promises as fsp } from 'node:fs'
import { readFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execSync } from 'node:child_process'

export function globalConfigPath() {
  const base = process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config')
  return path.join(base, 'coord-agent', 'config.json')
}
export function projectConfigPath() {
  return process.env.COORD_CONFIG || path.join(process.cwd(), 'coord.config.json')
}
function readJson(p) {
  try { return JSON.parse(readFileSync(p, 'utf8')) } catch { return {} }
}
function gitName() {
  try { return execSync('git config user.name', { encoding: 'utf8' }).trim() } catch { return '' }
}

export function loadProfile() {
  const projPath = projectConfigPath()
  const globPath = globalConfigPath()
  const proj = readJson(projPath)
  const glob = readJson(globPath)
  const git = gitName()
  const identity = process.env.COORD_USER || proj.user || glob.user || git || 'user'
  const identitySource = process.env.COORD_USER ? 'env COORD_USER'
    : proj.user ? `project ${path.basename(projPath)}`
    : glob.user ? 'global profile'
    : git ? 'git config user.name'
    : 'default'
  return {
    identity,
    identitySource,
    mode: process.env.COORD_MODE || proj.mode || glob.mode || 'attended',
    persona: process.env.COORD_PERSONA || proj.persona || glob.persona || null,
    sources: proj.sources || glob.sources, // undefined → store uses its default
    // Loop / dispatch / gates — opt-in; empty defaults mean zero behavior change.
    loop: proj.loop || glob.loop || { enabled: false, runner: 'cron', interval_s: 600 },
    dispatch: proj.dispatch || glob.dispatch || { max_inflight: 3, lease_ttl_sec: 600, worker_cmd: 'claude -p' },
    gates: proj.gates || glob.gates || { deny: [], needs: [], paths: [] },
    projPath,
    globPath,
  }
}

// Persist identity/mode/persona to the global profile (one-time setup).
export async function saveGlobalProfile(patch) {
  const p = globalConfigPath()
  await fsp.mkdir(path.dirname(p), { recursive: true })
  const next = { ...readJson(p), ...patch }
  await fsp.writeFile(p, JSON.stringify(next, null, 2) + '\n')
  return { path: p, profile: next }
}
