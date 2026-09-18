// Git-files backend: one task per JSON file under <root>/tasks/.
//
// The COMMON GROUND. <root> is a FIXED, absolute path (a dedicated worktree on an
// orphan `coord` branch, or a coordination repo) — NOT a path relative to the
// agent's current code worktree/PR branch. That decoupling is the whole point:
// an agent can be on any branch and still read/write the same shared store.
//
// When `sync.enabled`, the user's own `git pull/push` syncs the store across
// machines: pull before reads, commit+push after writes. Per-task files mean two
// agents touching DIFFERENT tasks never conflict; a `merge=union` attribute (set
// by `init`) keeps the rare same-file race safe.

import { promises as fs } from 'node:fs'
import path from 'node:path'
import * as gitsync from '../gitsync.mjs'

export function gitFilesAdapter({ id = 'local', root = 'coord', sync = null } = {}) {
  const tasksDir = path.join(root, 'tasks')
  const file = (taskId) => path.join(tasksDir, `${taskId}.json`)
  const ensure = () => fs.mkdir(tasksDir, { recursive: true })
  const pull = () => { if (sync?.enabled) gitsync.pull(root, sync) }
  const push = (msg) => { if (sync?.enabled) gitsync.commitPush(root, msg, sync) }

  async function readRaw(taskId) {
    try {
      return JSON.parse(await fs.readFile(file(taskId), 'utf8'))
    } catch (e) {
      if (e.code === 'ENOENT') return null
      throw e
    }
  }
  async function writeRaw(task) {
    await ensure()
    await fs.writeFile(file(task.id), JSON.stringify(task, null, 2) + '\n')
    return task
  }

  return {
    sourceId: id,
    type: 'gitfiles',

    async create(task) {
      pull()
      await writeRaw(task)
      push(`coord: post ${task.id}`)
      return task
    },
    async read(taskId) {
      pull()
      return readRaw(taskId)
    },
    async update(taskId, patch) {
      pull()
      const t = await readRaw(taskId)
      if (!t) return null
      Object.assign(t, patch)
      await writeRaw(t)
      push(`coord: update ${taskId}`)
      return t
    },
    // Append-only: a log entry's seq is its index; consumers read by cursor.
    async append(taskId, entry) {
      pull()
      const t = await readRaw(taskId)
      if (!t) return null
      const e = { seq: t.log.length, ...entry }
      t.log.push(e)
      await writeRaw(t)
      push(`coord: log ${taskId}#${e.seq}`)
      return e
    },
    async list() {
      pull()
      // Reads must never create anything: a store that doesn't exist yet is just
      // empty. (Otherwise the SessionStart hook would drop a coord/ folder into
      // every project you open.)
      let names
      try {
        names = (await fs.readdir(tasksDir)).filter((n) => n.endsWith('.json'))
      } catch (e) {
        if (e.code === 'ENOENT') return []
        throw e
      }
      const out = []
      for (const n of names) {
        const t = await readRaw(n.replace(/\.json$/, ''))
        if (t) out.push(t)
      }
      return out
    },

    // Generic JSON doc under the store root (e.g. runtime/<id>.json, INBOX) — for
    // loop state. Rides the same git-sync; lives outside tasks/ so list() ignores it.
    async readDoc(rel) {
      pull()
      try {
        return JSON.parse(await fs.readFile(path.join(root, rel), 'utf8'))
      } catch (e) {
        if (e.code === 'ENOENT') return null
        throw e
      }
    },
    async writeDoc(rel, obj, msg) {
      pull()
      const p = path.join(root, rel)
      await fs.mkdir(path.dirname(p), { recursive: true })
      await fs.writeFile(p, JSON.stringify(obj, null, 2) + '\n')
      push(msg || `coord: doc ${rel}`)
      return obj
    },
  }
}
