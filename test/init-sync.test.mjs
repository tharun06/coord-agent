// Verifies the common-ground model: `init` builds an orphan-branch worktree
// decoupled from the code branch, and the sync-enabled adapter commits coord
// writes to that branch (never to main). Runs against a real temp git repo.

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import url from 'node:url'
import { createStore } from '../src/store.mjs'
import { makeTools } from '../src/tools.mjs'

const here = path.dirname(url.fileURLToPath(import.meta.url))
const initScript = path.join(here, '..', 'src', 'init.mjs')
const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim()

test('init builds an orphan-branch common ground; sync commits coord writes off main', async () => {
  const repo = await fs.mkdtemp(path.join(os.tmpdir(), 'coord-repo-'))
  git(repo, 'init', '-q', '-b', 'main')
  git(repo, 'config', 'user.email', 't@t')
  git(repo, 'config', 'user.name', 'Tester')
  await fs.writeFile(path.join(repo, 'code.txt'), 'pretend source')
  git(repo, 'add', '-A')
  git(repo, 'commit', '-q', '-m', 'initial code')

  // run `init` from inside the repo
  execFileSync('node', [initScript], { cwd: repo, encoding: 'utf8' })

  // config written with an ABSOLUTE root + sync on the coord branch
  const cfg = JSON.parse(await fs.readFile(path.join(repo, 'coord.config.json'), 'utf8'))
  const src = cfg.sources[0]
  assert.equal(src.type, 'gitfiles')
  assert.equal(src.sync.enabled, true)
  assert.equal(src.sync.branch, 'coord')
  assert.ok(path.isAbsolute(src.root), 'root is absolute, not cwd-relative')

  // the worktree is checked out on the orphan branch
  assert.equal(git(src.root, 'rev-parse', '--abbrev-ref', 'HEAD'), 'coord')
  await fs.access(path.join(src.root, 'tasks'))

  // a write through the sync-enabled adapter commits to coord
  const tools = makeTools(createStore({ sources: cfg.sources, identity: 'pavan' }))
  const posted = await tools.post_task({ title: 'mic', needs: ['build:linux'] })
  const id = posted.task.split(':')[1]
  await fs.access(path.join(src.root, 'tasks', `${id}.json`))
  assert.match(git(src.root, 'log', '--oneline'), /coord: post/)

  // and main never received the coordination state
  const mainTree = git(repo, 'ls-tree', '-r', '--name-only', 'main')
  assert.ok(!mainTree.split('\n').some((f) => f.startsWith('tasks/')), 'main has no coord tasks')
  assert.ok(mainTree.split('\n').includes('code.txt'), 'main still has the code')
})
