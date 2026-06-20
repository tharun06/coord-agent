// The coord tool surface. Pure logic over a store, unit-tested without the MCP
// transport. Identity/mode/persona come from a `profile` provider so they can be
// resolved live (the server reads the persisted profile each call → set_profile
// takes effect immediately). Default provider uses the store's fixed values.

import { checkHealth } from './health.mjs'
import { saveGlobalProfile } from './config.mjs'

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
      return { ok: true, sources, note: 'server reads sources from coord.config.json at startup' }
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
  }
}

export const TOOL_NAMES = ['whoami', 'set_profile', 'configure', 'health', 'post_task', 'find_tasks', 'accept', 'log', 'read', 'activity']
