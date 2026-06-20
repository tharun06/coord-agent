// The coord tool surface — Phase 1 core set. Pure logic over a store, so it is
// unit-tested directly (test/coord.test.mjs) without the MCP SDK. The server
// (src/server.mjs) is a thin wrapper around these functions.
//
// Identity: every write is attributed to the user (`as: user`) by default, or to
// the agent/persona (`as: agent`) when running autonomously. coord owns nothing
// and verifies nothing — it writes on the user's behalf with the user's own auth.

import { checkHealth } from './health.mjs'

const now = () => new Date().toISOString()
const newId = () => `t-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`

export function makeTools(store) {
  const me = store.identity

  function author(as) {
    const kind = as || (store.mode === 'persona' ? 'agent' : 'user')
    return kind === 'agent'
      ? { as: 'agent', agent: store.persona || me }
      : { as: 'user', user: me }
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
    // Phase 1: configuration is read at server startup from coord.config.json;
    // this echoes intent. Persisting it is a host concern (the server reloads).
    async configure({ sources } = {}) {
      return { ok: true, sources, note: 'server reads sources from coord.config.json at startup' }
    },

    // Verify prerequisites: Node, SDK, identity, and each source (gitfiles
    // writable; a future github source needs gh auth or a PAT).
    async health() {
      return checkHealth({ sources: store.sources, identity: me })
    },

    async post_task({ title, details = '', needs = [], assign_to = null } = {}) {
      if (!title) return { error: 'title_required' }
      const id = newId()
      const t = {
        id,
        title,
        details,
        needs,
        status: assign_to ? 'claimed' : 'open',
        assignee: assign_to,
        created_by: me,
        created_at: now(),
        source: store.def.sourceId,
        log: [{ seq: 0, ts: now(), author: author(), kind: 'note', message: `created task: ${title}` }],
      }
      await store.def.create(t)
      if (assign_to) {
        await store.def.append(id, { ts: now(), author: author(), kind: 'assign', message: `assigned to ${assign_to}` })
      }
      return { task: gid(store.def, t), status: t.status }
    },

    async find_tasks({ status = null, tag = null, mine = false } = {}) {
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

    // The handshake commitment point: accepting assigns the task to you.
    async accept({ task } = {}) {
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

    // Read the WHOLE thread by cursor — never just the newest entry (the
    // prototype's one real bug). Pass after=<cursor> to get only newer entries.
    async read({ task, after = -1 } = {}) {
      const { adapter, nativeId } = resolve(task)
      const t = await adapter.read(nativeId)
      if (!t) return { error: 'not_found' }
      return {
        task,
        title: t.title,
        status: t.status,
        assignee: t.assignee,
        entries: t.log.filter((e) => e.seq > after),
        cursor: t.log.length - 1,
      }
    },

    // Where is the work going on? Recently-touched tasks across all sources.
    async activity({ limit = 20 } = {}) {
      const rows = []
      for (const a of store.adapters) {
        for (const t of await a.list()) {
          const last = t.log[t.log.length - 1]
          rows.push({
            task: gid(a, t),
            title: t.title,
            status: t.status,
            assignee: t.assignee,
            last_ts: last?.ts,
            last: last?.message,
            by: last?.author,
          })
        }
      }
      rows.sort((x, y) => String(y.last_ts || '').localeCompare(String(x.last_ts || '')))
      return { activity: rows.slice(0, limit) }
    },
  }
}

export const TOOL_NAMES = ['configure', 'health', 'post_task', 'find_tasks', 'accept', 'log', 'read', 'activity']
