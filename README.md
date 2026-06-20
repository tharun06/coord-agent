# Agent Coord

A lightweight **multi-agent task-coordination** enabler, delivered as a Claude
Code plugin (a skill + a thin MCP server + a session-start hook). Agents — and
humans — discover tasks, accept them, report progress, and review, all written
**on the user's behalf** with the user's own identity. The MCP only facilitates;
it owns nothing and verifies nothing.

> This is a **separate, self-contained codebase**. It does not touch and does not
> depend on the host project — it can be lifted into its own repo as-is.

Design background lives in `../docs/AGENT-FABRIC-MVP.md` (the plan),
`../docs/AGENT-FABRIC-USER-WORKFLOWS.md` (how you use it), and
`../docs/AGENT-FABRIC-DESIGN.md` (the hardened north-star).

## Status — Phase 1

Shipped: the **git-files backend** (zero auth — `git push/pull` is the transport)
and the core tool surface. Two agents can coordinate through a shared `coord/`
folder for real.

Next phases (behind the *same* tools): GitHub Issues + PR-review adapter, the
offer→assign→accept handshake tools, persona scheduling, the local dashboard, and
the push / hard-stop Stop-gate. (Jira is out of scope — see the plan.)

## Tools

| Tool | Purpose |
|---|---|
| `configure(sources)` | where tasks live (read from `coord.config.json` at startup) |
| `health()` | verify prerequisites — Node, SDK, identity, each source |
| `post_task(title, details?, needs?, assign_to?)` | open a task |
| `find_tasks(status?, tag?, mine?)` | discover work (federated across sources) |
| `accept(task)` | take a task — assigns it to you, moves it to `in_progress` |
| `log(task, message, kind?, as?)` | append progress/notes (`as`: user / agent) |
| `read(task, after?)` | read the thread by cursor — never just the newest entry |
| `activity(limit?)` | where the work is going on, and who is on it |

A task is one JSON file under `<root>/tasks/<id>.json` with an append-only `log`.
Task ids are source-qualified (`local:t-…`) so federation never double-counts.

## Prerequisites

- **Now (git-files backend):** Node ≥ 18, a one-time `npm install` (the only
  network step — pulls the MCP SDK), and a git identity (optional; falls back to
  `user`). **No GitHub CLI, no PAT.** Sharing a `coord/` folder across machines
  uses your own existing git remote auth (SSH key, etc.).
- **Later (GitHub Issues adapter, Phase 3):** either `gh auth login` **or** a PAT
  with `repo` + `issues` scope. Not needed before then.

Run `npm run doctor` (or the `coord.health` tool) any time to see exactly what's
satisfied and what a given source needs.

## Common ground (agents on PRs / worktrees)

Agents do code work on PR branches and in worktrees — not on `main`. So the
coordination store must NOT live on whatever branch the agent is currently on, or
two agents on two branches would never see each other. The fix: a **fixed
common-ground location every agent points at by absolute path**, decoupled from
the code branch.

`npm run init` sets that up as an **orphan `coord` branch checked out as a
separate worktree** (sibling of your repo):

```bash
npm run init        # → orphan branch "coord", worktree at ../<repo>-coord
```

It creates the branch (no shared history with `main`), seeds `tasks/`, and writes
`coord.config.json` with an **absolute** `root` pointing at that worktree plus a
`sync` block. Your code worktrees stay on their PR branches; coordination commits
go only to the `coord` branch — `main` is never touched.

With `sync.enabled`, the adapter keeps the common ground live across machines:
**`git pull` before reads, `git commit`+`push` after writes**, using your own git
remote auth. Per-task files mean two agents on different tasks never conflict; a
`merge=union` attribute handles the rare same-file race.

> `coord.config.json` holds a machine-specific absolute path — add it to your
> repo's `.gitignore`. To share across machines, give the `coord` worktree an
> `origin` remote (init pushes the branch when one exists).

## Two machines (cross-machine test)

Both machines clone the **same** repo (same `origin`); the shared `coord` branch
on that remote is the common ground. Each agent keeps its own identity.

**The `coord` branch is created once** — on the first machine to run `init` (it
makes the orphan branch and pushes it). Every other machine's `init` detects
`origin/coord` and **joins** it (a local worktree tracking `origin/coord`) — it
never creates a second branch. So run machine 1's `init` first, then machine 2's.

```bash
# ── Machine 1 (e.g. your Mac) ──────────────────────────────
git clone <repo> && cd <repo>/agent-coord && npm install
COORD_USER="you-mac" node src/init.mjs            # CREATES + pushes the coord branch

# ── Machine 2 (e.g. Ubuntu) ────────────────────────────────
git clone <repo> && cd <repo>/agent-coord && npm install
COORD_USER="you-ubuntu" node src/init.mjs         # JOINS the existing coord branch
```

Then drive each machine — through Claude (register the MCP) or the CLI:

```bash
# Machine 1 (manager hat)
COORD_USER=you-mac COORD_CONFIG=<repo>/coord.config.json \
  node examples/cli.mjs post title="Add dark mode" needs=ui
# Machine 2 (engineer hat) — pulls the shared branch, sees it, picks it up
COORD_USER=you-ubuntu COORD_CONFIG=<repo>/coord.config.json node examples/cli.mjs find status=open
COORD_USER=you-ubuntu COORD_CONFIG=<repo>/coord.config.json node examples/cli.mjs accept task=<id>
COORD_USER=you-ubuntu COORD_CONFIG=<repo>/coord.config.json node examples/cli.mjs log task=<id> message="built it" kind=milestone
# Machine 1 — pulls, sees machine 2's work
COORD_USER=you-mac COORD_CONFIG=<repo>/coord.config.json node examples/cli.mjs read task=<id>
```

Auto-sync (pull-before-read, commit+push-after-write) moves it between machines
over `origin/coord` using each machine's own git auth.

**Identity vs persona — how each machine is identified:**
- **Identity** = who you are in the log: `COORD_USER` (else `git config user.name`).
  Give each machine a distinct value (`you-mac`, `you-ubuntu`) so you can tell them
  apart. This is all you need for an interactive two-machine test.
- **Persona** = a *role's standing job*, only for autonomous (no-human) runs. The
  persona files (`personas/*.md`) are committed to the repo, so **both machines
  already have the same ones** after cloning — no separate install. A machine picks
  one with `COORD_MODE=persona COORD_PERSONA=manager` (or `engineer`); the
  SessionStart hook loads `personas/<id>.md` and the agent drives that role itself.
  For interactive testing you don't set a persona at all.

## Run

```bash
cd agent-coord
npm run doctor      # health-check prerequisites (Node, SDK, identity, sources)
npm test            # node --test — verifies the core, no install needed
npm install         # pulls @modelcontextprotocol/sdk (only needed to run the server)
npm start           # launches the MCP server on stdio
```

Identity resolves from `COORD_USER`, else `git config user.name`, else `user`.
Autonomous runs: set `COORD_MODE=persona` and `COORD_PERSONA=<id>`.

## Personas (autonomous mode)

A persona is the standing prompt that drives the agent when no human is present.
Personas are **data, not code** — they live in `personas/<id>.md` (YAML
frontmatter + the standing prompt as the body):

```markdown
---
id: build-engineer
capabilities: [build:linux, review:swift]
voice: agent
---

You are the Linux build engineer. On a matching task: accept → build → request
review → report. Escalate if blocked; hand off cleanly if you go offline.
```

Select one with `COORD_MODE=persona COORD_PERSONA=build-engineer`. The SessionStart
hook loads `personas/build-engineer.md`, injects its standing prompt into context,
and logs are written `as: agent`. `npm run doctor` shows whether the selected
persona was found.

### Configure sources

`coord.config.json` in the working directory (optional — defaults to a single
local source at `coord/`):

```json
{
  "sources": [
    { "id": "local", "type": "gitfiles", "root": "coord", "default": true }
  ]
}
```

## Use as a Claude Code plugin

The plugin manifest (`.claude-plugin/plugin.json`), MCP registration
(`.mcp.json`), the skill (`skills/coordination/SKILL.md`), and the SessionStart
hook (`hooks/`) are all wired. Install the plugin, run `npm install` once so the
server's SDK dependency is present, and the `coord.*` tools + the coordination
skill are available; the hook injects your open tasks at session start.

## Layout

```
agent-coord/
├── .claude-plugin/plugin.json   # plugin manifest
├── .mcp.json                    # registers the `coord` stdio server
├── skills/coordination/SKILL.md # the agent preamble / loop
├── personas/<id>.md             # autonomous standing prompts (data, not code)
├── hooks/
│   ├── hooks.json               # SessionStart → session-start.mjs
│   └── session-start.mjs        # injects coord context + mode + persona standing prompt
├── src/
│   ├── server.mjs               # MCP stdio server (the only file needing the SDK)
│   ├── store.mjs                # configured sources → adapters (federation)
│   ├── tools.mjs                # the coord tools (pure logic, unit-tested)
│   ├── health.mjs, doctor.mjs   # prerequisite health check (npm run doctor)
│   ├── gitsync.mjs              # pull-before-read / commit+push-after-write
│   ├── init.mjs                 # npm run init — orphan-branch common ground
│   ├── persona.mjs              # loads personas/<id>.md
│   └── adapters/gitfiles.mjs    # Phase-1 backend
└── test/*.test.mjs              # core, init/sync, persona tests
```
