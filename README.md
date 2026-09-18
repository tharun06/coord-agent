# Coord Agent

A lightweight **multi-agent task-coordination** enabler, delivered as a Claude
Code plugin (skills + an MCP server + a session-start hook). Agents — and humans —
discover tasks, accept them, report progress, and review, all written **on the
user's behalf** with the user's own identity. The MCP only facilitates; it owns
nothing and verifies nothing.

## Install (as a Claude Code plugin)

```text
/plugin marketplace add pavanmuthozu06/coord-agent
/plugin install coord-agent@coord-agent
```

Start a new session, then run the **coord-setup** skill (or
`coord.set_profile(user: "you")`) to get started. The server is shipped pre-bundled
— **no `npm install` at install time**.

> Prerequisites & what it runs — see [Prerequisites](#prerequisites) below.

Design background:
[DESIGN](docs/AGENT-FABRIC-DESIGN.md) ·
[MVP plan](docs/AGENT-FABRIC-MVP.md) ·
[user workflows](docs/AGENT-FABRIC-USER-WORKFLOWS.md).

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
| `whoami()` | awareness — your identity, mode, persona, sources |
| `set_profile(user?, mode?, persona?)` | persist identity once (no env vars) |
| `configure(sources)` | where tasks live (from `coord.config.json`; re-read when the file changes) |
| `init(branch?, path?, orchestrator?, interval?)` | set up the shared `coord` branch/worktree for the current repo (see [Common ground](#common-ground-agents-on-prs--worktrees)) |
| `health()` | verify prerequisites — Node, identity, persona, each source |
| `post_task(title, details?, needs?, assign_to?)` | open a task |
| `find_tasks(status?, tag?, mine?)` | discover work (federated across sources) |
| `accept(task)` | take a task — assigns it to you, moves it to `in_progress` |
| `complete_task(task, message?)` | close a task (`done`); refuses while a human question is open |
| `log(task, message, kind?, as?)` | append progress/notes (`as`: user / agent) |
| `read(task, after?)` | read the thread by cursor — never just the newest entry |
| `activity(limit?)` | where the work is going on, and who is on it |
| `await_input(task, question, …)` | park for a human + ask clearly (status → `needs_human`) |
| `pending_inputs(mine?)` | the human inbox — parked questions awaiting an answer |
| `resolve_input(task, answer)` | human answers → resume the task |
| `lease_acquire / renew / release(task, …)` | one sub-agent per task (ttl + fencing token) |
| `loop_claim / loop_ack / loop_release / loop_status` | self-pacing tick lease, cursors, idle backoff |
| `inflight(mine?)` | in-flight sub-agent registry (stale = reapable) |

A task is one JSON file under `<root>/tasks/<id>.json` with an append-only `log`.
Task ids are source-qualified (`local:t-…`) so federation never double-counts.

## Prerequisites

- **Now (git-files backend):** just **Node ≥ 18** and **git**. The MCP server ships
  **pre-bundled** (`dist/server.mjs`, zero runtime dependencies) — no `npm install`
  at install time. Identity defaults to your git name (override it once — see Setup).
  **No GitHub CLI, no PAT.** Sharing across machines uses your own git remote auth.
- **Later (GitHub Issues adapter):** either `gh auth login` **or** a PAT with
  `repo` + `issues` scope. Not needed before then.

Run `npm run doctor` (or the `coord.health` tool) any time to see what's satisfied.

### What it runs (transparency)

This plugin acts **as you**, with your privileges. It:

- **runs `git`** (`pull`/`commit`/`push`) to sync the shared coordination store —
  commits land only on a dedicated `coord` branch, never your code branches;
- **asks Claude to spawn sub-agents** (an orchestrator agent dispatches workers with
  Claude Code's own sub-agent tool — the plugin itself starts no processes besides `git`);
- **writes files** under the coord worktree and `~/.config/coord-agent/`;
- optionally **runs `gh`** only if you configure a GitHub source (not in Phase 1).

It does **not** store secrets and never writes credentials into the log (resources
are referenced by URL). For an irreversible or policy-gated action it **stops and
asks you** (the human gate) rather than guessing. Review what it can do and grant
git/file permissions accordingly.

## Setup & identity

Easiest: run the **coord-setup** skill in Claude — it checks your current state
(`whoami` + `health`), asks how you want to be identified, persists it, and
optionally creates/joins the shared `coord` branch.

Manually, set your identity once (then no env vars are needed):

```bash
npm run cli -- set-profile user=pavan-mac    # saved to ~/.config/coord-agent/config.json
npm run cli -- whoami                         # confirm
```

Identity resolves, most specific first: env `COORD_USER` → project
`coord.config.json` → global profile → `git config user.name` → `user`. The MCP
exposes the same as `coord.set_profile` and `coord.whoami` (changes apply live —
no restart).

## Common ground (agents on PRs / worktrees)

Agents do code work on PR branches and in worktrees — not on `main`. So the
coordination store must NOT live on whatever branch the agent is currently on, or
two agents on two branches would never see each other. The fix: a **fixed
common-ground location every agent points at by absolute path**, decoupled from
the code branch.

**`coord.init`** sets that up as an **orphan `coord` branch checked out as a
separate worktree** (sibling of your repo). As a plugin user, just ask Claude to
"set up coord" (the **coord-setup** skill calls the tool), from the root of the git
repo you want to coordinate in. It:

- creates the branch (no shared history with `main`) — or **joins** it if
  `origin/coord` already exists (that's how a second machine connects);
- seeds `tasks/`, writes/merges `coord.config.json` with an **absolute** `root`
  pointing at that worktree plus a `sync` block (existing keys/sources are kept, so
  it's safe to re-run);
- **pushes the `coord` branch to `origin`** if a remote exists.

The new source applies immediately — no session restart. Your code worktrees stay on
their PR branches; coordination commits go only to the `coord` branch — `main` is
never touched. Without `init`, tasks are kept in `./coord/` in the current
directory: local only and not synced.

From a dev clone of this repo you can do the same from a shell, run inside the repo
you want to coordinate in: `node /path/to/coord-agent/src/init.mjs`
(`--orchestrator [--interval 600]` also enables the autonomous loop).

With `sync.enabled`, the adapter keeps the common ground live across machines:
**`git pull` before reads, `git commit`+`push` after writes**, using your own git
remote auth. Per-task files mean two agents on different tasks never conflict; a
`merge=union` attribute handles the rare same-file race.

> `coord.config.json` holds a machine-specific absolute path — add it to your
> repo's `.gitignore`. To share across machines, give the `coord` worktree an
> `origin` remote (init pushes the branch when one exists).

## Two machines (cross-machine test)

Both machines clone the **same project repo** (same `origin`), install the plugin,
and run setup from that repo's root. The shared `coord` branch on `origin` is the
common ground. Each agent keeps its own identity.

**The `coord` branch is created once** — on the first machine to run `init` (it
makes the orphan branch and pushes it). Every other machine's `init` detects
`origin/coord` and **joins** it (a local worktree tracking `origin/coord`) — it
never creates a second branch. So set up machine 1 first, then machine 2.

1. **Machine 1** (your project repo, root): `set_profile(user: "you-mac")`, then
   `coord.init` (or "run coord-setup").
2. **Machine 2** (a clone of the same project repo, root): `set_profile(user:
   "you-ubuntu")`, then `coord.init` — it joins.
3. Post on one machine, discover + accept on the other, and read the thread back —
   through Claude, or headlessly with the CLI from a clone of this repo:

```bash
# Machine 1 (manager hat)
COORD_USER=you-mac COORD_CONFIG=<project-repo>/coord.config.json \
  node /path/to/coord-agent/examples/cli.mjs post title="Add dark mode" needs=ui
# Machine 2 (engineer hat) — pulls the shared branch, sees it, picks it up
COORD_USER=you-ubuntu COORD_CONFIG=<project-repo>/coord.config.json node /path/to/coord-agent/examples/cli.mjs find status=open
COORD_USER=you-ubuntu COORD_CONFIG=<project-repo>/coord.config.json node /path/to/coord-agent/examples/cli.mjs accept task=<id>
COORD_USER=you-ubuntu COORD_CONFIG=<project-repo>/coord.config.json node /path/to/coord-agent/examples/cli.mjs log task=<id> message="built it" kind=milestone
# Machine 1 — pulls, sees machine 2's work; then closes it
COORD_USER=you-mac COORD_CONFIG=<project-repo>/coord.config.json node /path/to/coord-agent/examples/cli.mjs read task=<id>
COORD_USER=you-mac COORD_CONFIG=<project-repo>/coord.config.json node /path/to/coord-agent/examples/cli.mjs complete task=<id>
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

## Run (from a clone — for development / CLI testing)

```bash
cd coord-agent
npm run demo        # zero-setup walkthrough (you as both manager + engineer)
npm run doctor      # health-check (Node, identity, sources)
npm test            # node --test — core tests, no install
npm install         # dev only — pulls the SDK + esbuild
npm run build       # rebuild dist/server.mjs (the shipped, zero-dep bundle)
npm start           # launches the bundled MCP server (node dist/server.mjs)
```

Identity comes from your saved profile (see Setup above) — no env vars needed.
Autonomous runs: set `mode: persona` + a `persona` id (via `set_profile`, or
`COORD_MODE`/`COORD_PERSONA`).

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

## Long-running loop, sub-agents & the human gate

For agents that run continuously (an "orchestrator"), not just interactively:

- **The loop.** The `coord-tick` skill is one poll of the board: take the tick
  lease (`loop_claim` — exits if another tick runs, a human is attended, or it's not
  due yet) → sync → pick up matching open work → dispatch a sub-agent per task → keep
  leases fresh → escalate to a human instead of guessing → `loop_ack` cursors →
  `loop_release` (idle ticks back off the cadence). Set it up with
  `coord.init` and `orchestrator: true` (or `node src/init.mjs --orchestrator` from a
  clone) — that writes a `loop` config + selects the `orchestrator` persona — and
  then **schedule it yourself**: a headless cron
  (`claude -p "/coord-agent:coord-tick"`) or, in a session,
  `/loop 10m /coord-agent:coord-tick`. `init` returns the exact lines. If a headless
  run is denied permission for the coord tools, add
  `--allowedTools mcp__plugin_coord-agent_coord`.
  Per-identity loop state (lease, cursors, idle streak) lives in `runtime/<id>.json`,
  synced with the store. `loop_status()` inspects it; `loop.enabled=false` is the
  kill switch.
- **Sub-agents do the work.** When the orchestrator claims a task it
  `lease_acquire`s it (ttl + fencing token) and asks Claude to spawn a sub-agent to execute — one
  worker per task; a second tick/machine gets `{busy}` and never double-spawns. The
  worker logs milestones and calls `lease_release(outcome)`; a dead worker's lease
  goes stale and the task becomes re-dispatchable (never a deadlock).
- **The human gate — wait, don't guess.** When something is irreversible, ambiguous,
  or policy-gated (`gates.deny`/`needs`/`paths` in config), the agent calls
  `await_input` and parks the task as `needs_human` instead of acting. Parked tasks
  are skipped by the loop (no spinning) and surface to the human via
  `pending_inputs` and the SessionStart `⛔ NEEDS YOU` block. The human answers with
  `resolve_input`, and the agent resumes from exactly where it parked. See the
  `coord-gate` and `coord-tick` skills.

Attended and loop coexist on one identity/store: claims + leases prevent
double-work, so you can work some tasks by hand while others run on the loop.

> Shipped: the human gate + one-sub-agent leasing (Step 1) AND the self-pacing loop
> — singleton tick lease, persisted cursors, idle backoff, attended-suppression, and
> the in-flight registry (Step 2). The cron/`/loop` scheduler is wired by
> `init --orchestrator`; the event-driven daemon runner is the remaining extension.

## Use as a Claude Code plugin

The plugin manifest (`.claude-plugin/plugin.json`), the marketplace
(`.claude-plugin/marketplace.json`), MCP registration (`.mcp.json` → the bundled
`dist/server.mjs`), the `coord-*` skills (`coord-work`, `coord-setup`, `coord-gate`,
`coord-tick`, `coord-persona`), and the SessionStart hook (`hooks/`) are all wired.
Install via the marketplace (see [Install](#install-as-a-claude-code-plugin)); the
`coord.*` tools + skills become available and the hook injects your open tasks at
session start. The server is pre-bundled, so there's **no install step**.

> Maintainers: after changing `src/`, run `npm run build` to refresh
> `dist/server.mjs` and commit it (that bundle is what the plugin ships). Run
> `claude plugin validate .` before publishing.

## Layout

```
coord-agent/
├── .claude-plugin/
│   ├── plugin.json              # plugin manifest
│   └── marketplace.json         # self-hosted marketplace entry
├── dist/server.mjs              # bundled MCP server (shipped; zero runtime deps)
├── LICENSE                      # MIT
├── .mcp.json                    # registers the `coord` server → dist/server.mjs
├── skills/                      # all coord-* skills
│   ├── coord-work/SKILL.md      # the agent loop / etiquette
│   ├── coord-setup/SKILL.md     # interactive setup (whoami → set_profile → init)
│   ├── coord-persona/SKILL.md   # create/edit a persona (your preferences)
│   ├── coord-gate/SKILL.md      # human gate — wait, don't guess
│   └── coord-tick/SKILL.md      # the long-running loop body
├── personas/<id>.md             # autonomous standing prompts (data, not code)
├── hooks/
│   ├── hooks.json               # SessionStart → session-start.mjs
│   └── session-start.mjs        # injects coord context + mode + persona standing prompt
├── docs/AGENT-FABRIC-*.md       # design (north star), MVP plan, user workflows
├── examples/{demo,cli}.mjs      # npm run demo / npm run cli — drive a machine, no Claude
├── src/
│   ├── server.mjs               # MCP server source (bundled → dist/ via npm run build)
│   ├── config.mjs               # persisted profile (identity/mode/persona resolution)
│   ├── store.mjs                # configured sources → adapters (federation)
│   ├── tools.mjs                # the coord tools (pure logic, unit-tested)
│   ├── health.mjs, doctor.mjs   # prerequisite health check (npm run doctor)
│   ├── gitsync.mjs              # pull-before-read / commit+push-after-write
│   ├── initlib.mjs              # orphan-branch common ground (used by the `init` tool + CLI)
│   ├── init.mjs                 # CLI wrapper: node src/init.mjs
│   ├── persona.mjs              # loads personas/<id>.md
│   └── adapters/gitfiles.mjs    # Phase-1 backend
└── test/*.test.mjs              # core, init/sync, persona, profile, gate/loop, e2e server tests
```
