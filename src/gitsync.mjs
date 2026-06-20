// Best-effort git sync for the coordination store. Used by the gitfiles adapter
// when a source has `sync.enabled`. All operations are safe to call when there
// is no remote (they skip), so local/offline use never breaks.

import { execFileSync } from 'node:child_process'

function run(root, args) {
  return execFileSync('git', ['-C', root, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
}

export function tryGit(root, args) {
  try {
    return { ok: true, out: run(root, args) }
  } catch (e) {
    return { ok: false, error: (e.stderr || e.message || String(e)).toString().trim() }
  }
}

export function hasRemote(root, remote = 'origin') {
  const r = tryGit(root, ['remote'])
  return r.ok && r.out.split('\n').filter(Boolean).includes(remote)
}

// Pull the coordination branch before a read so discovery sees others' work.
export function pull(root, { remote = 'origin', branch } = {}) {
  if (!hasRemote(root, remote)) return { ok: true, skipped: 'no-remote' }
  const args = branch ? ['pull', '--no-edit', '--no-rebase', remote, branch] : ['pull', '--no-edit', '--no-rebase']
  return tryGit(root, args)
}

// Commit + push after a write so others can discover it. Retries on a
// non-fast-forward (someone else pushed first) by pulling and pushing again.
export function commitPush(root, message, { remote = 'origin', branch, push = true, retries = 2 } = {}) {
  tryGit(root, ['add', '-A'])
  const status = tryGit(root, ['status', '--porcelain'])
  if (status.ok && status.out === '') return { ok: true, skipped: 'nothing-to-commit' }
  const c = tryGit(root, ['commit', '-m', message])
  if (!c.ok) return c
  if (!push || !hasRemote(root, remote)) return { ok: true, pushed: false, reason: push ? 'no-remote' : 'push-disabled' }
  for (let i = 0; i <= retries; i++) {
    const p = tryGit(root, branch ? ['push', remote, `HEAD:${branch}`] : ['push'])
    if (p.ok) return { ok: true, pushed: true }
    pull(root, { remote, branch })
  }
  return { ok: false, error: 'push failed after retries (non-fast-forward?)' }
}
