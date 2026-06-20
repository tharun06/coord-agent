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

If `mcp-sdk` shows "not yet installed", reassure them it auto-installs on first
server launch — no manual `npm install` needed.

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
- **Yes** → run `npm run init` in their repo (creates the orphan `coord` branch on
  the first machine, or joins it on later machines), then re-run `coord.health` to
  confirm the synced worktree. Remind them to run machine 1's init first and to
  gitignore `coord.config.json`.
- **No / just trying it solo** → skip it; the default local `./coord` store works.

## 5. Confirm + first action
Summarize: identity, mode, sources, initialized or not. Then offer the first move:
"post your first task" (`coord.post_task`) or "see what's open" (`coord.find_tasks`).
