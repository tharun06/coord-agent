---
name: coord-setup
description: Interactively set up Agent Coord — check current state, capture and persist the user's identity, optionally create/join the shared coord branch, and confirm. Use when the user wants to set up, configure, initialize, onboard to, or "get started with" coord, or asks how to begin.
---

# Set up Agent Coord (interactive)

Walk the user through setup conversationally. Confirm each step; keep it brief.
Do not echo secrets.

## 1. Awareness — check the current state first
Call `coord.whoami` and `coord.health`. Tell the user, plainly:
- who they currently appear as (identity) and where that came from,
- the mode (attended/persona) and any persona,
- the configured sources and whether the common ground is set up (health shows the
  source — for git-files, whether it's a synced worktree on the `coord` branch).

(The server ships pre-bundled — there is nothing to `npm install`.)

## 2. Identity — capture and persist it
Ask how they want to appear in the shared log (a short handle, e.g. `pavan-mac` on
one machine, `pavan-ubuntu` on another). Persist it:
`coord.set_profile(user: "<their handle>")`. Then call `coord.whoami` again and
confirm it now reflects the new identity. (This is saved once in the global
profile — they won't need to set env vars again.)

## 3. Roles
Ask whether they'll act as **manager**, **engineer**, or **both**. Explain:
- For interactive use, roles are **per-task** — they can post a task (manager) and
  accept/work another (engineer) freely. No persona needed.
- A **persona** is only for autonomous (no-human) runs; if they want that later,
  they'd set `mode: persona` + a `persona` id (a file in `personas/`).

## 4. Common ground — only if coordinating across machines/branches
Ask: do you want to coordinate across machines (or across branches/worktrees)?
- **Yes** → call the **`coord.init`** tool (it works on the git repo Claude was
  started in — so this must be the repo root). **Tell the user first** what it does:
  it creates (or, on a later machine, joins) an orphan `coord` branch as a separate
  worktree next to the repo, writes `coord.config.json`, and **pushes the `coord`
  branch to `origin`** if a remote exists. Then re-run `coord.health` to confirm the
  synced worktree — the new source applies immediately, no restart. Read out any
  `warnings` from the result: gitignore `coord.config.json`, and start Claude from the
  repo root if it says so. Machine 1 runs `init` first; other machines join.
  (There is no `npm run init` in a plugin user's repo — always use the tool.)
- For an **autonomous orchestrator** machine, call `coord.init` with
  `orchestrator: true` and relay the returned `schedule` lines — the user still has
  to schedule them (cron, or `/loop` in a session).
- **No / just trying it solo** → skip it; tasks are kept in `./coord` in the current
  directory, local only and not synced.

## 5. Confirm + first action
Summarize: identity, mode, sources, initialized or not. Then offer the first move:
"post your first task" (`coord.post_task`) or "see what's open" (`coord.find_tasks`).
