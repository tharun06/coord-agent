// Covers: reads never create the store dir; complete_task; the init tool (incl.
// merge-not-clobber + orchestrator schedule); and an end-to-end run of the real
// server over stdio (init takes effect immediately, nothing stray in the project).

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawn, execFileSync } from 'node:child_process'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import url from 'node:url'
import { createStore } from '../src/store.mjs'
import { makeTools } from '../src/tools.mjs'
import { checkHealth } from '../src/health.mjs'

const here = path.dirname(url.fileURLToPath(import.meta.url))
const serverPath = path.join(here, '..', 'src', 'server.mjs')
const tmp = (p) => fs.mkdtemp(path.join(os.tmpdir(), p))
const git = (cwd, ...a) => execFileSync('git', a, { cwd, encoding: 'utf8' }).trim()
const exists = (p) => fs.access(p).then(() => true, () => false)

async function mkRepo() {
  const repo = await fs.mkdtemp(path.join(os.tmpdir(), 'coord-fx-repo-'))
  git(repo, 'init', '-q', '-b', 'main')
  git(repo, 'config', 'user.email', 't@t')
  git(repo, 'config', 'user.name', 'Tester')
  await fs.writeFile(path.join(repo, 'code.txt'), 'x')
  git(repo, 'add', '-A')
  git(repo, 'commit', '-q', '-m', 'init')
  return repo
}
const mk = (root, identity, extra = {}) =>
  makeTools(createStore({ sources: [{ type: 'gitfiles', id: 'local', root, default: true }], identity, ...extra }))

test('reads never create the store dir (find/activity/pending/health)', async () => {
  const base = await tmp('coord-nomk-')
  const root = path.join(base, 'does-not-exist-yet')
  const t = mk(root, 'me')
  assert.deepEqual((await t.find_tasks({})).tasks, [])
  assert.deepEqual((await t.activity()).activity, [])
  assert.deepEqual((await t.pending_inputs({})).pending, [])
  const h = await checkHealth({ sources: [{ type: 'gitfiles', id: 'local', root }], identity: 'me' })
  assert.equal(h.ok, true)
  assert.match(h.checks.find((c) => c.name === 'source:local').detail, /not created yet/)
  assert.equal(await exists(root), false, 'nothing was created by read-only calls')
})

test('complete_task: closes, is idempotent, and respects ownership / the human gate / leases', async () => {
  const root = await tmp('coord-done-')
  const alice = mk(root, 'alice')
  const bob = mk(root, 'bob')
  const mallory = mk(root, 'mallory')

  const { task } = await alice.post_task({ title: 'ship it' })
  await bob.accept({ task }) // assignee = bob, creator = alice

  assert.equal((await mallory.complete_task({ task })).error, 'not_yours') // neither assignee nor creator

  // human gate cannot be bypassed
  await bob.await_input({ task, question: 'safe to ship?' })
  assert.equal((await bob.complete_task({ task })).error, 'needs_human')
  await alice.resolve_input({ task, answer: 'yes' })

  // another identity's live lease blocks completion; the holder may complete
  const lease = await bob.lease_acquire({ task, worker: 'w1' })
  assert.ok(lease.token)
  assert.equal((await alice.complete_task({ task })).error, 'leased')

  const done = await bob.complete_task({ task, message: 'shipped' })
  assert.equal(done.status, 'done')
  const r = await alice.read({ task })
  assert.equal(r.status, 'done')
  assert.equal(r.entries.at(-1).kind, 'done')
  assert.equal(r.entries.at(-1).message, 'shipped')

  assert.equal((await alice.complete_task({ task })).already_done, true) // idempotent
  assert.equal((await alice.complete_task({ task: 'local:nope' })).error, 'not_found')
})

test('init tool: builds the common ground, merges (never clobbers) config, orchestrator returns schedule', async () => {
  const repo = await mkRepo()
  // pre-existing config that a re-run must NOT destroy
  await fs.writeFile(path.join(repo, 'coord.config.json'), JSON.stringify({
    user: 'keepme', gates: { deny: ['rm -rf'] }, sources: [{ id: 'other', type: 'gitfiles', root: '/tmp/other' }],
  }))
  const t = mk(path.join(repo, 'unused'), 'me')

  const r = await t.init({ cwd: repo, orchestrator: true, interval: 300 })
  assert.equal(r.ok, true)
  assert.ok(path.isAbsolute(r.worktree))
  assert.equal(git(r.worktree, 'rev-parse', '--abbrev-ref', 'HEAD'), 'coord')
  assert.match(r.schedule.cron, /^\*\/5 \* \* \* \*/)
  assert.match(r.schedule.cron, /claude -p "\/coord-agent:coord-tick"/)
  assert.match(r.schedule.session, /^\/loop 5m \/coord-agent:coord-tick$/)

  const cfg = JSON.parse(await fs.readFile(path.join(repo, 'coord.config.json'), 'utf8'))
  assert.equal(cfg.user, 'keepme') // preserved
  assert.deepEqual(cfg.gates.deny, ['rm -rf']) // preserved
  assert.equal(cfg.sources[0].id, 'local') // ours first + default
  assert.equal(cfg.sources[0].root, r.worktree)
  assert.equal(cfg.sources[0].sync.branch, 'coord')
  assert.ok(cfg.sources.some((s) => s.id === 'other')) // preserved
  assert.equal(cfg.persona, 'orchestrator')
  assert.equal(cfg.loop.enabled, true)
  assert.equal(cfg.loop.interval_s, 300)

  // idempotent: a second run doesn't duplicate the source
  const r2 = await t.init({ cwd: repo })
  assert.equal(r2.ok, true)
  const cfg2 = JSON.parse(await fs.readFile(path.join(repo, 'coord.config.json'), 'utf8'))
  assert.equal(cfg2.sources.filter((s) => s.id === 'local').length, 1)
  assert.equal(cfg2.user, 'keepme')

  // main never receives coordination state
  assert.ok(!git(repo, 'ls-tree', '-r', '--name-only', 'main').includes('tasks/'))
})

test('init tool: not a git repo → clean error; warns when started below the repo root', async () => {
  const notRepo = await tmp('coord-notgit-')
  const t = mk(path.join(notRepo, 'x'), 'me')
  assert.equal((await t.init({ cwd: notRepo })).error, 'not_a_git_repo')

  const repo = await mkRepo()
  const sub = path.join(repo, 'packages', 'app')
  await fs.mkdir(sub, { recursive: true })
  const r = await t.init({ cwd: sub })
  assert.equal(r.ok, true)
  assert.ok(r.warnings.some((w) => /repo root/.test(w)))
})

// ── real server over stdio ─────────────────────────────────────────────────
function rpcClient(child) {
  const pend = {}
  let buf = ''
  child.stdout.on('data', (d) => {
    buf += d
    let i
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i).trim()
      buf = buf.slice(i + 1)
      if (!line) continue
      const m = JSON.parse(line)
      if (m.id && pend[m.id]) { pend[m.id](m); delete pend[m.id] }
    }
  })
  let n = 0
  const rpc = (method, params) => new Promise((res) => {
    const id = ++n
    pend[id] = res
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n')
  })
  const call = async (name, args = {}) => JSON.parse((await rpc('tools/call', { name, arguments: args })).result.content[0].text)
  return { rpc, call }
}

test('server e2e: reads leave the project clean; init applies immediately; tasks land in the coord worktree', { timeout: 60000 }, async () => {
  const repo = await mkRepo()
  const xdg = await tmp('coord-fx-xdg-')
  const env = { ...process.env, XDG_CONFIG_HOME: xdg, COORD_USER: 'e2e' }
  delete env.COORD_CONFIG
  delete env.COORD_MODE
  delete env.COORD_PERSONA
  const child = spawn('node', [serverPath], { cwd: repo, env, stdio: ['pipe', 'pipe', 'inherit'] })
  try {
    const { rpc, call } = rpcClient(child)
    await rpc('initialize', { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 't', version: '0' } })
    const names = (await rpc('tools/list', {})).result.tools.map((t) => t.name)
    assert.ok(names.includes('init') && names.includes('complete_task'))
    assert.equal(names.length, 23)

    // read-only calls must not litter the project
    assert.deepEqual((await call('find_tasks')).tasks, [])
    assert.equal(await exists(path.join(repo, 'coord')), false, 'no stray coord/ dir from reads')

    // init via the tool, then use the store WITHOUT restarting the server
    const init = await call('init')
    assert.equal(init.ok, true)
    const posted = await call('post_task', { title: 'e2e task' })
    const id = posted.task.split(':')[1]
    assert.ok(await exists(path.join(init.worktree, 'tasks', `${id}.json`)), 'task written to the coord worktree')
    assert.equal(await exists(path.join(repo, 'coord')), false, 'still no stray coord/ dir')

    await call('accept', { task: posted.task })
    assert.equal((await call('complete_task', { task: posted.task, message: 'e2e done' })).status, 'done')
    assert.equal((await call('read', { task: posted.task })).status, 'done')
    assert.match(git(init.worktree, 'log', '--oneline'), /coord: log/) // synced commits on the coord branch
  } finally {
    child.kill()
  }
})
