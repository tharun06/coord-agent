// npm run demo — a zero-setup walkthrough of being BOTH manager and engineer.
// Uses a throwaway store in a temp dir. No git, no Claude, nothing committed.

import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createStore } from '../src/store.mjs'
import { makeTools } from '../src/tools.mjs'

const root = await fs.mkdtemp(path.join(os.tmpdir(), 'coord-demo-'))
const me = process.env.COORD_USER || 'you'
const coord = makeTools(createStore({ sources: [{ type: 'gitfiles', id: 'local', root, default: true }], identity: me }))
const line = (s) => console.log(s)

line(`\nYou are "${me}" — wearing BOTH hats. Throwaway store: ${root}\n`)

line('— as MANAGER: post a task —')
const { task } = await coord.post_task({ title: 'Add dark mode toggle', details: 'Settings → appearance', needs: ['ui'] })
line(`  posted ${task}`)

line('\n— discover open work —')
for (const t of (await coord.find_tasks({ status: 'open' })).tasks) {
  line(`  • ${t.task} [${t.status}] ${t.title}  (needs: ${t.needs.join(', ')})`)
}

line('\n— as ENGINEER: accept + work it —')
await coord.accept({ task })
await coord.log({ task, message: 'wired the toggle; persists to settings', kind: 'milestone' })
await coord.log({ task, message: 'ready for review @ commit a1b2c3d', kind: 'review' })

line('\n— the task thread (what anyone discovers) —')
const r = await coord.read({ task })
line(`  ${r.title}  [${r.status}] → assignee: ${r.assignee}`)
for (const e of r.entries) {
  const who = e.author.user || e.author.agent
  line(`    #${e.seq}  ${e.author.as}:${who}  ·  ${e.kind}  ·  ${e.message}`)
}

line('\n— activity (where work is going on) —')
for (const a of (await coord.activity()).activity) line(`  • ${a.title} [${a.status}] — last: ${a.last}`)

line('\nDone — that was you, both manager and engineer. Nothing was committed or pushed.\n')
await fs.rm(root, { recursive: true, force: true })
