# Agent Coord — initial plan (the enabler MVP)

A deliberately small first cut of the agent-coordination idea: an **enabler**,
not a control plane. It ships as a single Claude Code **plugin** (a skill + a thin
MCP + a couple of hooks + config). The MCP only *facilitates* — it owns nothing
and verifies nothing; the agent reads and writes coordination state **as the
user** (the user's own git/GitHub/Jira identity, exactly like today's prototype
commits authored by the real person — no bot, no GitHub App, no enforcement
middleware). Humans and agents work the same tasks through the same store.

> The full, hardened architecture lives in
> [`AGENT-FABRIC-DESIGN.md`](AGENT-FABRIC-DESIGN.md) (the "north star"). This MVP
> intentionally drops most of it (fencing epochs, hard CAS locks, webhooks,
> sandbox, key-pinning, presence service) and keeps only what an enabler needs.
> The two cheap lessons it *does* keep, because they're free: **read the whole
> task log via a cursor — never just the newest entry** (the prototype's one real
> bug), and **keep logs append-only**.

---

## 1. The shape — one plugin

```
agent-coord/
├── plugin.json                       # manifest: declares skill + mcp + hooks + command
├── skills/coordination/SKILL.md      # the loop + etiquette (the "preamble")
├── commands/coord.md                 # /coord — human entry point (optional)
├── hooks/
│   ├── session-start.(sh|js)         # ingest coord context + choose attended/persona mode (§5,§7)
│   └── stop-gate.(sh|js)             # hard-stop: block turn-end while a user push is pending (§8)
├── personas/<id>.json                # persona configs (§5)
├── coord.config.json                 # configured task sources — jira/github/gitfiles (§4)
└── mcp/coord-server.(ts|py)          # the tools (§9) over a backend-adapter interface
```

Nothing else. No scheduler service, no webhook router — autonomy is just a cron
that starts a session, and the session-start hook does the rest.

---

## 2. Identity & authorship — "as user" vs "as agent"

Every log entry records *who is really speaking*, as an explicit field — never an
assumption:

```jsonc
"author": { "as": "user" | "agent", "user": "pavan", "agent": "coord-linux", "persona": "build-engineer" }
```

- **Attended** (the human is driving, dictating or approving) → `as: "user"`. The
  agent is the scribe; the entry renders as "Pavan (via agent)".
- **Autonomous** (status pings, persona-driven work) → `as: "agent"`. Renders as
  the persona, e.g. "build-engineer".

The `log` tool takes an optional `as:`; it defaults from the current **mode**
(§5), so the agent rarely sets it by hand. This single field is what makes
persona work and hard-stops legible in the trail forever.

---

## 3. Modes & persona — who drives when the human is away

A **persona** is a small config blob, not a runtime:

```jsonc
// personas/build-engineer.json
{ "id":"build-engineer", "capabilities":["build:linux","review:swift"],
  "standing_prompt":"You are the Linux build engineer. On an accepted build:* task,
     build, screenshot, request review, report. Hand off cleanly if you go offline.",
  "voice":"agent" }
```

Mode is decided once, at session start, by the hook (§7):

| Trigger | Mode | Authorship | Behaviour |
|---|---|---|---|
| Human present (interactive session) | **attended** | `as: user` | hard-stops ask the human live |
| Scheduled/cron run, or explicit `--persona` flag | **persona** | `as: agent` | loads `standing_prompt`, drives accepted tasks, escalates instead of guessing |

Same agent, two hats — the §2 authorship field records which hat was on.

---

## 4. The store — federated, configurable, backend-agnostic

The store is a set of **configured sources** behind one adapter interface; the
tool surface is identical regardless of backend. **Jira is out of scope for the
MVP** — its adapter shape is preserved in the north-star spec for later. The MVP
ships two backends: **GitHub Issues** (primary) and **git-files** (the zero-auth
fallback = the prototype substrate).

```jsonc
coord.configure({ sources: [
  { id:"gh",    type:"github",   repo:"acme/coord", default:true },
  { id:"local", type:"gitfiles", path:"coord/" }     // zero-auth fallback (the prototype substrate)
]})
```

**Federation semantics (chosen): query all at once.**
- `find_tasks` / `activity` fan out across **every** configured source and merge
  the results, so an agent discovers work wherever it lives (GitHub Issues *and*
  local files).
- `post_task` writes to the `default` source (or a named one).
- Merge needs light **dedup/identity**: a task's stable id is
  `<source_id>:<native_id>` (e.g. `gh:acme/coord#88`), so the same task from two
  sources never double-counts and links stay resolvable.
- Adapter interface (one method set per backend): `list(query)`, `create(task)`,
  `append(task, entry)`, `read(task)`, `set_status(task, s)`, `assign(task, who)`.
  Adding a backend = one adapter; no protocol change.

### Common ground — decoupling coordination from the code branch

Agents run on PR branches and worktrees, not `main`, so the store must not live on
the agent's current branch (or two agents on two branches never see each other).
The fix: a **fixed common-ground location pointed at by absolute path**, decoupled
from the code branch. For the git-files backend this is an **orphan `coord` branch
checked out as a separate worktree** (created by `init`); code worktrees stay on
their PR branches while coordination commits land only on `coord` — `main` is
untouched. With sync enabled the adapter does `git pull` before reads and
`commit`+`push` after writes (per-task files + a `merge=union` attribute keep
concurrent writes safe). For the GitHub backend the common ground is the Issues
repo itself, so this is moot. (Implemented in `agent-coord/`: `npm run init`.)

Each adapter maps the same concepts natively:

| Concept | GitHub | git-files |
|---|---|---|
| task | Issue | `coord/<id>.md` |
| work + review | branch + PR (`Closes #<task>`) | a referenced branch/commit |
| log | comments | append-only body |
| status | labels | front-matter field |
| assignee | assignee | front-matter field |
| discover | search | folder scan |
| write identity | you (via `gh`) | you (git author) |

---

## 5. Task lifecycle & the assignment handshake

"I post it, but the *right* person should work on it." Solved with a lightweight
**offer → assign → accept** handshake instead of a free-for-all grab. Works pull
*or* push; nothing is "being worked" until an **accept** (the commitment point).
Claims stay advisory — no hard lock.

```
  post_task(needs:[caps], assign_to?)        ← you (manager)
        │
        ├─ offer(task)         ← candidates raise a hand (+ their caps)   [pull]
        ├─ assign(task, to)    ← you pick, or auto-match needs⊆caps       [push]
        │
   accept(task) / decline(task, why)          ← the assignee commits or passes
        │ (accept)
   log(...) milestones  →  request review  →  review verdict  →  set_status(done)
```

States are just a status field: `open → claimed → in_progress → in_review →
done` (+ `blocked`). Roles (manager / engineer / reviewer) are per-task labels,
not identities.

### Where the code + review live — task Issue ↔ work PR

In the GitHub backend the task is the **Issue** (the coordination thread); the
actual code is a **branch + PR**. They link the native way — no custom glue:

1. The doer opens a PR whose body carries a **closing keyword**, `Closes #<task>`.
   GitHub cross-links the two automatically (both directions) and **closes the
   task Issue when the PR merges**. coord ensures the keyword is present when
   `request_review` runs.
2. coord also records the link in the task thread: `request_review` posts a log
   entry on the Issue with the **PR URL + head commit**, so the dashboard and any
   non-GitHub reader see it too.
3. **Review is the native PR review** (approve / request-changes), optionally
   gated by branch protection (1 approval + green checks). The verdict shows on the
   linked PR and coord mirrors it into the task log.
4. On merge, `Closes #<task>` closes the Issue → coord reads that and sets the task
   status to `done`.

**Grouping several PRs under one task (an epic):** the parent Issue uses a GitHub
**task list** — `- [ ] acme/coord#101` — which GitHub renders as tracked sub-items
with a progress rollup ("2 of 3 done") that coord reads. So the task↔PR reference
lives in three native, free places — the PR's `Closes #N`, the Issue's linked-PR
timeline / Development sidebar, and (for groups) the parent's task list — with
coord additionally logging the PR URL + commit for the dashboard.

> git-files fallback: there are no PRs. A task file references the work **branch +
> commit SHA**, and "review" is a verdict entry in the log (no server-side merge
> gate). This is the degraded, zero-auth mode.

---

## 6. Discovery — tasks, and where the work is going on

- **`find_tasks(status?, tag?, mine?)`** — federated list/search across all
  sources; `mine:true` = created-by-me or assigned-to-me.
- **`activity()`** — recently-touched tasks + who's on them + last update, across
  all sources. This is the "discover where work is going on" answer: an agent (or
  human) sees what's in flight without a presence service — it's folded from the
  logs' timestamps + assignees.

---

## 7. The hook layer — make coord ambient

Shipped in the plugin so the agent works "using coord" without being re-told:

- **`SessionStart` hook** — injects the coord preamble + the user's open/assigned
  tasks into context, and **chooses the mode** (attended vs persona, §3). This is
  how the skill stops being something you invoke and becomes ambient.
- **`Stop` hook (`stop-gate`)** — the hard-stop enforcer (§8).
- *(optional)* **`UserPromptSubmit` hook** — tags the turn with the active task /
  captures a mid-session user "push" as a directive.

---

## 8. Hard-stop for user input

Confirmed interpretation: *when a user pushes an instruction/override in, the
agent must halt and take it* (human directive — not git code pushes). Two paths:

- **Agent-initiated:** `coord.await_input(task, question)` marks a checkpoint and
  blocks. Attended → asks the human live; persona mode → sets `needs-human` +
  notifies and moves to other work rather than guessing.
- **User-pushed interrupt:** the human posts `coord.push(task, directive)` (a
  high-priority entry). The **`Stop` hook refuses to let the agent end its turn
  while an unaddressed push exists on an active task** — so when you push, the
  agent can't quietly finish; it hard-stops and takes the input first.

That `Stop`-hook + `push` pair is the "make it stop on my input" lever.

---

## 9. Local dashboard

`coord.dashboard()` folds current state and writes a **self-contained local HTML
file** you open in a browser (no server, no hosting). Layout: two lanes —
**created by me** and **assigned to me** — each grouped by status (open /
in-progress / in-review / done), plus a recent-activity feed and who's on what.
Read-only visualization over the same logs; regenerated on demand.

---

## 10. MCP tool surface (facilitation only — grouped)

| Group | Tools |
|---|---|
| config | `configure(sources)`, `set_persona(id)` |
| discover | `find_tasks(status?, tag?, mine?)`, `activity()` |
| handshake | `post_task(title, details, needs[], assign_to?)`, `offer(task)`, `assign(task, to)`, `accept(task)`, `decline(task, why)` |
| work | `log(task, message, kind, as?)`, `read(task, after?)`, `set_status(task, status)` |
| review | `request_review(task, pr?, branch?, commit)`, `submit_review(task, verdict, findings?)` |
| human-loop | `await_input(task, question)`, `push(task, directive)` |
| visualize | `dashboard()` |

Every write goes to the configured source(s) under **your** identity. The MCP
verifies nothing — it's plumbing; trust is your existing repo/Jira permissions.
Some tools may merge during build (e.g. `accept` could fold `set_status`).

---

## 11. Deliberately cut (lives in the north-star spec, not here)

Fencing epochs, hard CAS locks, the webhook router, a presence service, the
capability sandbox, secret-scanner-as-enforcement, GitHub App / bot identity,
Projects board, Ed25519 signing, independent-review enforcement. Each can bolt on
later behind the same tool names if a real need (a second org, an untrusted
participant) shows up. Until then, the enabler stays an enabler.

---

## 12. Build order

1. **Adapter + tools over one backend** (git-files — zero auth, fastest to prove):
   `configure`, `post_task`, `find_tasks`, `accept`, `log`, `read`, `activity`.
2. **The skill + session-start hook** — coord becomes ambient; modes work.
3. **GitHub Issues adapter** — same tools; `find_tasks`/`activity` now federate
   git-files + Issues; review runs through the linked PR (`Closes #<task>`).
4. **Handshake + human-loop** — `offer/assign/decline`, `await_input`, `push` +
   the Stop-gate hook.
5. **Dashboard** — `coord.dashboard()` writes the local HTML.
6. **Persona mode** — autonomous cron sessions drive accepted tasks.

Plan only — no code yet.
