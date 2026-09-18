// The coord tool surface. Pure logic over a store, unit-tested without the MCP
// transport. Identity/mode/persona come from a `profile` provider so they can be
// resolved live (the server reads the persisted profile each call → set_profile
// takes effect immediately). Default provider uses the store's fixed values.

import { checkHealth } from './health.mjs'
import { saveGlobalProfile, loadProfile } from './config.mjs'
import { runInit } from './initlib.mjs'

const now = () => new Date().toISOString()
const newId = () => `t-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`

export function makeTools(store, { profile } = {}) {
  const getProfile = profile || (() => ({ identity: store.identity, mode: store.mode, persona: store.persona }))

  function author(as) {
    const { mode, persona, identity } = getProfile()
    const kind = as || (mode === 'persona' ? 'agent' : 'user')
    return kind === 'agent' ? { as: 'agent', agent: persona || identity } : { as: 'user', user: identity }
  }
  const gid = (adapter, t) => `${adapter.sourceId}:${t.id}`
  function resolve(ref) {
    const s = String(ref)
    const i = s.indexOf(':')
    if (i < 0) return { adapter: store.def, nativeId: s }
    const a = store.byId[s.slice(0, i)]
    return a ? { adapter: a, nativeId: s.slice(i + 1) } : { adapter: store.def, nativeId: s }
  }

  const ttlAt = (s) => new Date(Date.now() + s * 1000).toISOString()
  const newToken = () => `lz-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`
  // The latest unanswered kind:"ask" entry (parked human question). One at a time.
  function openAsk(t) {
    let last = null
    for (const e of t.log) if (e.kind === 'ask') last = { seq: e.seq, id: `ask-${e.seq}`, ask: e.ask || {}, ts: e.ts }
    if (!last) return null
    const answered = t.log.some((e) => e.kind === 'answer' && e.answer?.ask === last.id)
    return answered ? null : last
  }

  // Per-identity loop runtime (lease/cursors/idle), stored via the default
  // source's generic doc store so it rides the same git-sync.
  const RUNTIME = (id) => `runtime/${String(id).replace(/[^a-zA-Z0-9_.-]/g, '_')}.json`
  const blankRuntime = (id) => ({ identity: id, leases: {}, cursors: {}, idle_streak: 0, next_due: null, ticks: [], stop: false })
  async function loadRuntime() {
    const id = getProfile().identity
    if (!store.def.readDoc) return blankRuntime(id)
    return (await store.def.readDoc(RUNTIME(id))) || blankRuntime(id)
  }
  async function saveRuntime(rt) {
    if (store.def.writeDoc) await store.def.writeDoc(RUNTIME(rt.identity), rt, `coord: loop ${rt.identity}`)
    return rt
  }
  const isFresh = (l) => l && l.expires_at && Date.parse(l.expires_at) > Date.now()

  return {
    // Awareness: who am I, what mode, which sources.
    async whoami() {
      const p = getProfile()
      return {
        identity: p.identity,
        mode: p.mode,
        persona: p.persona || null,
        sources: store.adapters.map((a) => ({ id: a.sourceId, type: a.type })),
      }
    },

    // Persist identity/mode/persona once (global profile) — no more env vars.
    async set_profile({ user, mode, persona } = {}) {
      const patch = {}
      if (user !== undefined) patch.user = user
      if (mode !== undefined) patch.mode = mode
      if (persona !== undefined) patch.persona = persona
      const r = await saveGlobalProfile(patch)
      return {
        ok: true,
        saved: r.path,
        profile: { user: r.profile.user ?? null, mode: r.profile.mode ?? 'attended', persona: r.profile.persona ?? null },
      }
    },

    async configure({ sources } = {}) {
      return { ok: true, sources, note: 'sources come from coord.config.json; the server re-reads it when the file changes' }
    },

    // Set up the shared coordination store for the current git repo (orphan
    // `coord` branch as a separate worktree + coord.config.json). Idempotent.
    // This is what plugin users run — there is no `npm run init` in their repo.
    async init({ cwd, branch, path: wt, orchestrator, interval } = {}) {
      return runInit({ cwd: cwd || process.cwd(), branch: branch || 'coord', path: wt || null, orchestrator: !!orchestrator, interval: interval || 600 })
    },

    async health() {
      const p = getProfile()
      return checkHealth({ sources: store.sources, identity: p.identity, mode: p.mode, persona: p.persona })
    },

    async post_task({ title, details = '', needs = [], assign_to = null } = {}) {
      if (!title) return { error: 'title_required' }
      const me = getProfile().identity
      const id = newId()
      const t = {
        id, title, details, needs,
        status: assign_to ? 'claimed' : 'open',
        assignee: assign_to, created_by: me, created_at: now(),
        source: store.def.sourceId,
        log: [{ seq: 0, ts: now(), author: author(), kind: 'note', message: `created task: ${title}` }],
      }
      await store.def.create(t)
      if (assign_to) await store.def.append(id, { ts: now(), author: author(), kind: 'assign', message: `assigned to ${assign_to}` })
      return { task: gid(store.def, t), status: t.status }
    },

    async find_tasks({ status = null, tag = null, mine = false } = {}) {
      const me = getProfile().identity
      const tasks = []
      for (const a of store.adapters) {
        for (const t of await a.list()) {
          if (status && t.status !== status) continue
          if (tag && !(t.needs || []).includes(tag)) continue
          if (mine && t.created_by !== me && t.assignee !== me) continue
          tasks.push({ task: gid(a, t), title: t.title, status: t.status, assignee: t.assignee, needs: t.needs, source: a.sourceId })
        }
      }
      return { tasks }
    },

    async accept({ task } = {}) {
      const me = getProfile().identity
      const { adapter, nativeId } = resolve(task)
      const t = await adapter.read(nativeId)
      if (!t) return { error: 'not_found' }
      await adapter.update(nativeId, { status: 'in_progress', assignee: me })
      await adapter.append(nativeId, { ts: now(), author: author(), kind: 'accept', message: `${me} accepted` })
      return { ok: true, task, status: 'in_progress', assignee: me }
    },

    // Close a task (terminal). Ownership is advisory like the rest of coord: the
    // assignee or the creator may close it (anyone, if unassigned). It REFUSES
    // while a human question is open (the gate can't be bypassed) or while another
    // identity holds a live worker lease. Idempotent.
    async complete_task({ task, message = '' } = {}) {
      const me = getProfile().identity
      const { adapter, nativeId } = resolve(task)
      const t = await adapter.read(nativeId)
      if (!t) return { error: 'not_found' }
      if (t.status === 'done') return { ok: true, task, status: 'done', already_done: true }
      if (t.assignee && t.assignee !== me && t.created_by !== me) return { error: 'not_yours' }
      const ask = openAsk(t)
      if (ask) return { error: 'needs_human', ask: ask.id }
      if (t.lease && isFresh(t.lease) && t.lease.holder !== me) return { error: 'leased', lease: t.lease }
      await adapter.append(nativeId, { ts: now(), author: author(), kind: 'done', message: message || `${me} completed` })
      await adapter.update(nativeId, { status: 'done', lease: null })
      return { ok: true, task, status: 'done' }
    },

    async log({ task, message, kind = 'note', as = null } = {}) {
      if (!message) return { error: 'message_required' }
      const { adapter, nativeId } = resolve(task)
      const e = await adapter.append(nativeId, { ts: now(), author: author(as), kind, message })
      return e ? { ok: true, seq: e.seq } : { error: 'not_found' }
    },

    async read({ task, after = -1 } = {}) {
      const { adapter, nativeId } = resolve(task)
      const t = await adapter.read(nativeId)
      if (!t) return { error: 'not_found' }
      return {
        task, title: t.title, status: t.status, assignee: t.assignee,
        entries: t.log.filter((e) => e.seq > after),
        cursor: t.log.length - 1,
      }
    },

    async activity({ limit = 20 } = {}) {
      const rows = []
      for (const a of store.adapters) {
        for (const t of await a.list()) {
          const last = t.log[t.log.length - 1]
          rows.push({ task: gid(a, t), title: t.title, status: t.status, assignee: t.assignee, last_ts: last?.ts, last: last?.message, by: last?.author })
        }
      }
      rows.sort((x, y) => String(y.last_ts || '').localeCompare(String(x.last_ts || '')))
      return { activity: rows.slice(0, limit) }
    },

    // ── Human gate ──────────────────────────────────────────────────────────
    // Park a task for a human and WAIT — never guess. Idempotent on an open ask.
    async await_input({ task, question, why = '', trigger = 'explicit_blocked', options = null, recommend = null, recommend_why = null } = {}) {
      if (!question) return { error: 'question_required' }
      const { adapter, nativeId } = resolve(task)
      const t = await adapter.read(nativeId)
      if (!t) return { error: 'not_found' }
      const existing = openAsk(t)
      if (existing) return { ok: true, ask: existing.id, status: 'needs_human', already: true }
      const e = await adapter.append(nativeId, {
        ts: now(), author: author(), kind: 'ask', message: `needs human: ${question}`,
        ask: { trigger, question, why, options, recommend, recommend_why },
      })
      await adapter.update(nativeId, { status: 'needs_human' })
      return { ok: true, ask: `ask-${e.seq}`, status: 'needs_human' }
    },

    // The human's inbox — every needs_human task with its open question.
    async pending_inputs({ mine = false, assignee = null, source = null } = {}) {
      const me = getProfile().identity
      const pending = []
      for (const a of store.adapters) {
        if (source && a.sourceId !== source) continue
        for (const t of await a.list()) {
          if (t.status !== 'needs_human') continue
          if (mine && t.created_by !== me && t.assignee !== me) continue
          if (assignee && t.assignee !== assignee) continue
          const open = openAsk(t)
          if (!open) continue
          pending.push({
            task: gid(a, t), title: t.title, ask: { id: open.id, ...open.ask },
            age_sec: Math.round((Date.now() - Date.parse(open.ts)) / 1000), waiting_on: 'human',
          })
        }
      }
      return { pending }
    },

    // Human answers → append (as user), resume in_progress (or open/done).
    async resolve_input({ task, answer, ask = null, note = null, then = null } = {}) {
      if (answer === undefined || answer === null) return { error: 'answer_required' }
      const { adapter, nativeId } = resolve(task)
      const t = await adapter.read(nativeId)
      if (!t) return { error: 'not_found' }
      const open = openAsk(t)
      if (!open) return { error: 'no_pending_ask' }
      if (ask && ask !== open.id) return { error: 'ask_mismatch', open: open.id }
      await adapter.append(nativeId, {
        ts: now(), author: author('user'), kind: 'answer', message: `answer: ${answer}`,
        answer: { ask: open.id, choice: answer, note },
      })
      let status = 'in_progress'
      if (then === 'open' || /^(abort|cancel|release)$/i.test(String(answer))) status = 'open'
      else if (then === 'done') status = 'done'
      await adapter.update(nativeId, { status })
      return { ok: true, resolved: open.id, status }
    },

    // ── Sub-agent leases (one worker per task; ttl + fencing token) ──────────
    async lease_acquire({ task, ttl_sec = 600, worker = null } = {}) {
      const me = getProfile().identity
      const { adapter, nativeId } = resolve(task)
      const t = await adapter.read(nativeId)
      if (!t) return { error: 'not_found' }
      if (t.assignee && t.assignee !== me) return { error: 'not_yours' }
      const cur = t.lease
      if (cur && cur.expires_at && Date.parse(cur.expires_at) > Date.now()) return { busy: true, lease: cur }
      const lease = { holder: me, worker, token: newToken(), started_at: now(), expires_at: ttlAt(ttl_sec), ttl_sec }
      await adapter.update(nativeId, { lease })
      return { ok: true, token: lease.token, expires_at: lease.expires_at }
    },

    async lease_renew({ task, token, ttl_sec = 600 } = {}) {
      const { adapter, nativeId } = resolve(task)
      const t = await adapter.read(nativeId)
      if (!t) return { error: 'not_found' }
      if (!t.lease) return { error: 'lease_lost' }
      if (token && t.lease.token !== token) return { error: 'lease_lost' }
      const expires_at = ttlAt(ttl_sec)
      await adapter.update(nativeId, { lease: { ...t.lease, expires_at, ttl_sec } })
      return { ok: true, expires_at }
    },

    // Clear the lease, append the outcome, set status. Token-gated + idempotent.
    async lease_release({ task, token, outcome = 'done', message = '' } = {}) {
      const { adapter, nativeId } = resolve(task)
      const t = await adapter.read(nativeId)
      if (!t) return { error: 'not_found' }
      if (!t.lease) return { ok: true, already_released: true }
      if (token && t.lease.token !== token) return { error: 'lease_lost' }
      const kind = outcome === 'review' ? 'review' : outcome === 'blocked' ? 'blocked' : 'done'
      await adapter.append(nativeId, { ts: now(), author: author(), kind, message: message || `worker ${outcome}` })
      const status = outcome === 'review' ? 'in_review' : outcome === 'blocked' ? 'blocked' : outcome === 'done' ? 'done' : 'in_progress'
      await adapter.update(nativeId, { lease: null, status })
      return { ok: true, outcome, status }
    },

    // ── Self-pacing loop state (per identity; rides git-sync) ────────────────
    // Singleton tick lease + attended-suppression + idle-backoff due check.
    async loop_claim({ scope = 'tick', ttl_s = 240 } = {}) {
      const rt = await loadRuntime()
      const cfg = loadProfile().loop || {}
      if (rt.stop) return { ok: false, stopped: true }
      if (scope === 'tick') {
        if (!cfg.enabled) return { ok: false, disabled: true }
        if (isFresh(rt.leases?.attended)) return { ok: false, busy: true, holder: 'attended' }
        if (isFresh(rt.leases?.tick)) return { ok: false, busy: true, holder: 'tick', exp: rt.leases.tick.expires_at }
        if (rt.next_due && Date.parse(rt.next_due) > Date.now()) return { ok: false, waiting: true, next_due: rt.next_due }
      }
      const lease = { token: `lk-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 5)}`, holder: rt.identity, expires_at: ttlAt(ttl_s) }
      rt.leases = { ...rt.leases, [scope]: lease }
      await saveRuntime(rt)
      return { ok: true, scope, token: lease.token, lease }
    },

    // Persist a per-task cursor AFTER the action is durably logged (monotonic).
    async loop_ack({ task, cursor } = {}) {
      const rt = await loadRuntime()
      const cur = rt.cursors?.[task]
      if (cur === undefined || cursor > cur) { rt.cursors = { ...rt.cursors, [task]: cursor }; await saveRuntime(rt) }
      return { ok: true, cursor: rt.cursors[task] }
    },

    // End the tick; idle ticks decay the cadence toward max_interval (backoff).
    async loop_release({ scope = 'tick', idle = false } = {}) {
      const rt = await loadRuntime()
      if (rt.leases) delete rt.leases[scope]
      const cfg = loadProfile().loop || {}
      const base = cfg.interval_s || 600
      const min = cfg.min_interval_s || 120
      const max = cfg.max_interval_s || 3600
      rt.idle_streak = idle ? (rt.idle_streak || 0) + 1 : 0
      let backoff_s = base
      if ((cfg.backoff || 'exp') === 'exp' && rt.idle_streak > 0) backoff_s = base * Math.pow(2, rt.idle_streak)
      backoff_s = Math.max(min, Math.min(max, Math.round(backoff_s)))
      rt.next_due = new Date(Date.now() + backoff_s * 1000).toISOString()
      rt.ticks = [...(rt.ticks || []).slice(-9), { ts: now(), idle }]
      await saveRuntime(rt)
      return { ok: true, next_due: rt.next_due, backoff_s, idle_streak: rt.idle_streak }
    },

    async loop_status() {
      const rt = await loadRuntime()
      const cfg = loadProfile().loop || {}
      return {
        enabled: !!cfg.enabled, mode: getProfile().mode, runner: cfg.runner || 'cron',
        interval_s: cfg.interval_s || 600, next_due: rt.next_due, idle_streak: rt.idle_streak || 0,
        leases: rt.leases || {}, cursors: rt.cursors || {}, last_ticks: rt.ticks || [], stop: !!rt.stop,
      }
    },

    // Derived in-flight registry — crash-safe (rebuilt from coord); fresh:false = reapable.
    async inflight({ mine = true } = {}) {
      const me = getProfile().identity
      const workers = []
      for (const a of store.adapters) {
        for (const t of await a.list()) {
          if (!t.lease) continue
          if (mine && t.assignee !== me && t.lease.holder !== me) continue
          const started = Date.parse(t.lease.started_at || t.lease.expires_at)
          workers.push({
            task: gid(a, t), worker: t.lease.worker || null, holder: t.lease.holder,
            expires_at: t.lease.expires_at, fresh: isFresh(t.lease),
            age_sec: Math.round((Date.now() - started) / 1000),
          })
        }
      }
      return { workers }
    },
  }
}

export const TOOL_NAMES = [
  'whoami', 'set_profile', 'configure', 'init', 'health',
  'post_task', 'find_tasks', 'accept', 'complete_task', 'log', 'read', 'activity',
  'await_input', 'pending_inputs', 'resolve_input',
  'lease_acquire', 'lease_renew', 'lease_release',
  'loop_claim', 'loop_ack', 'loop_release', 'loop_status', 'inflight',
]
