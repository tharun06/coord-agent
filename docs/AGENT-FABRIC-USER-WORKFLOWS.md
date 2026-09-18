# Agent Coord — user workflows

How a person actually uses the coordination enabler day to day. This is the
user-facing companion to the builder docs:
[`AGENT-FABRIC-MVP.md`](AGENT-FABRIC-MVP.md) (the initial plan) and
[`AGENT-FABRIC-DESIGN.md`](AGENT-FABRIC-DESIGN.md) (the north-star architecture).

## Mental model

> A shared to-do board that your agents — and your teammates' agents — can read
> and write, where you stay in the loop only when you choose to. Your agent acts
> as **you**; when you step away, a **persona** keeps driving.

You never learn a new place to look: tasks live in the tools your org already uses
(GitHub Issues, or plain git files), and the agent federates across all of them.
(Jira is out of scope for the MVP — see the plan doc.)

## Three ways you interact

| Entry point | When | How |
|---|---|---|
| **Ambient** | Normal sessions | A session-start hook loads your coord context + open tasks automatically — you just talk to your agent. |
| **`/coord`** | You want to drive a specific step by hand | A slash command surfaces post / find / accept / log / review / dashboard. |
| **Autonomous (persona)** | You're away | A scheduled run starts a session with no human; the agent adopts its persona and works accepted tasks. |

## Roles (per task — labels, not identities)

The same person/agent is a **requester** on one task and a **doer** or
**reviewer** on another. There is no fixed hierarchy.

- **Requester** — defines work, routes it to the right doer, accepts the result.
- **Doer** — discovers work, accepts it, does it, reports, asks for review.
- **Reviewer** — checks a doer's work and returns a verdict.
- **Persona** — the autonomous "you" that drives when you're not present.

---

## Workflow 1 — Post work and get it to the right person

**You want to:** hand off a task and have the *right* doer pick it up — not a
random grab.

```mermaid
sequenceDiagram
    actor You as You (requester)
    participant C as coord
    participant D as Doer agent/person
    You->>C: post_task(needs:[build:linux,hw:microphone])
    Note over C: task opens in your default source (a GitHub Issue)
    alt Pull — candidates volunteer
        D->>C: offer(task) + my capabilities
        You->>C: assign(task, to: that candidate)
    else Push — you pick directly
        You->>C: assign(task, to: ubuntu@orgB)
    end
    C-->>D: you've been assigned this task
    D->>C: accept(task)  (or decline with a reason)
    Note over C: only now is it "being worked"
```

**Steps**
1. You: "post a task — live mic capture on the Focal box, needs `build:linux` +
   `hw:microphone`." The agent calls `post_task`; the task opens in your default
   source.
2. Routing — either the agent **auto-matches** candidates whose capabilities
   cover `needs` and proposes one, candidates **offer** themselves, or you
   **assign** a specific person.
3. The assignee **accepts** (or declines with a reason). Nothing is "in progress"
   until an accept — that handshake is the commitment point.

**You see:** the task on your dashboard under "created by me", moving from `open`
→ `claimed` once accepted.

---

## Workflow 2 — Discover and pick up work

**You want to:** find what you (or your persona) should work on.

**Steps**
1. Ask "what's on my plate?" / "what's in flight?" — the agent calls `find_tasks`
   (federated across Jira + GitHub + local) and `activity` (what's moving and who's
   on it).
2. Pick one; the agent `accept`s it on your behalf (or `offer`s if it wasn't
   assigned to you yet).

**You see:** the task lands in your "assigned to me" lane; others now see you're on
it, so two people don't double-up.

---

## Workflow 3 — Do the work and report

**You want to:** leave a trail others can follow — and have it clear *who* spoke.

**Steps**
1. The agent does the work and posts milestones with `log` as it goes
   ("PulseAudioCapture builds; 8-pane screenshot attached", artifacts linked by URL).
2. **Authorship is explicit.** When you're driving and dictate/approve a note, it's
   logged **as you** ("Pavan, via agent"). When the agent reports on its own —
   automated status, persona-driven work — it's logged **as the agent/persona**.
   You can tell at a glance who is speaking in any entry.

**You see:** a clean, append-only thread on the task; the dashboard activity feed
shows your milestones with the right author icon.

---

## Workflow 4 — Request and perform review

**You want to:** gate work behind a second pair of eyes.

**Steps**
1. Doer side: "request review" → the agent posts a review request pinned to the
   exact commit/state, addressed to a capable reviewer (by capability, or someone
   you name).
2. Reviewer side: the reviewer (or their agent) picks it up, checks the work
   against a checklist, and returns **approve** or **changes requested**.
3. On approve → the doer marks it done. On changes → it bounces back with the
   findings, and the doer iterates.

On GitHub the work is a **PR linked to the task Issue** (`Closes #<task>` in the PR
body) and the review is the **native PR review**; coord records the PR URL + commit
on the task and mirrors the verdict back. When the PR merges, the task auto-closes
to `done`. (In the git-files fallback there's no PR — the task references the work
branch + commit, and the verdict is a log entry.)

**You see:** the task move `in_review` → `done` (or back to `in_progress`); the
verdict, the linked PR, and who approved are in the log.

---

## Workflow 5 — Run autonomously as a persona

**You want to:** keep work moving when you're not at the keyboard.

**Steps**
1. One-time: define a **persona** (a name, its capabilities, and a standing prompt
   describing its job — e.g. "the Linux build engineer").
2. Schedule it (a cron entry). Each run starts a session with no human; the
   session-start hook sees there's no human and **adopts the persona**.
3. The persona runs the normal loop: discover → accept matching work → do it →
   report → request review → hand off. Everything it writes is logged **as the
   agent**, so the trail is honest about what ran unattended.
4. If it hits something it shouldn't decide alone, it **escalates** (marks
   `needs-human`, notifies you) rather than guessing — see Workflow 6.

**You see:** progress accruing on tasks while you were away, each entry stamped
with the persona; anything blocked is flagged for you.

---

## Workflow 6 — Push a directive / hard-stop your agent

**You want to:** interrupt and steer — even mid-run — and have the agent actually
*stop* and take your input.

```mermaid
sequenceDiagram
    actor You
    participant C as coord
    participant A as Your agent
    A->>A: working a task autonomously
    You->>C: push(task, "use StatusNotifierItem, not legacy XEmbed")
    Note over C: high-priority directive recorded on the task
    A->>C: (next loop / turn) check for pending pushes
    Note over A: Stop-gate hook refuses to end the turn<br/>while an unaddressed push exists
    A-->>You: hard stop — acknowledges + applies your directive
```

**Two shapes:**
- **You push (interrupt):** you post a directive on a task. A Stop-gate hook
  prevents the agent from finishing its turn while your push is unaddressed — so it
  can't quietly carry on; it stops and applies your input.
- **Agent asks (checkpoint):** the agent hits a decision it wants you on and calls
  `await_input` — when you're present it asks you live; when you're away it flags
  `needs-human` and moves to other work.

**You see:** a red "needs your input / hard-stop" banner on the dashboard for that
task until you respond.

---

## Workflow 7 — See everything (the dashboard)

**You want to:** a glance at what went, what's going, across everything.

**Steps**
1. "show me the board" → the agent runs `dashboard`, which writes a self-contained
   local HTML file and opens it.
2. Two lanes — **created by me** and **assigned to me** — grouped by status, plus a
   recent-activity feed and a "needs your input" alert. No server, no login; it's a
   local file folded from the same logs.

---

## Workflow 8 — Hand off / go offline cleanly

**You want to:** stop mid-task without trapping context in your head or your
session.

**Steps**
1. "I'm stopping here" → the agent posts a handoff note: what's done, what's left,
   and links to artifacts.
2. It releases its (advisory) claim. The next capable doer — or your persona on the
   next run — picks it up with the full thread as context.

**You see:** the task returns to `open` (or stays assigned with a clear handoff
note); nothing is lost because all state is in the log, not the session.

---

## Workflow 9 — Cross-team collaboration

**You want to:** work with someone on another machine or team.

**Steps**
1. You both point coord at a shared rendezvous — a shared **GitHub repo** (Issues +
   PRs) or a shared **git folder** — via `configure`. Each agent keeps its own
   identity and permissions; discovery federates across the configured sources.
2. A task you open as an Issue is discoverable by their agent; their PR and review
   come back into the same task thread (linked via `Closes #<task>`). Each side
   writes as itself — coord just facilitates the meeting point.

**You see:** one task thread — the Issue plus its linked PR — that both sides
contributed to.

---

## A day in the life

**Attended (you're driving).** You open your agent; the hook has already loaded
your open tasks. You post the "live mic" task and assign it to the Ubuntu doer
(W1). You glance at the dashboard (W7), notice the GTK3 screenshots are ready for
review, and approve them (W4). You dictate a progress note — logged as you (W3) —
and stop for the day with a handoff (W8).

**Away (persona driving).** Overnight, your build-engineer persona wakes on its
cron (W5), accepts a `build:linux` task, builds, screenshots, and requests review —
all logged as the persona. It hits an ambiguous design choice and flags
`needs-human` (W6). In the morning you push one directive — "use StatusNotifierItem,
not legacy XEmbed" — and the Stop-gate makes the agent pick it up before doing
anything else (W6). One glance at the dashboard (W7) and you're caught up.

---

## Cheat sheet

| You want to… | Say / command | Tool(s) |
|---|---|---|
| Add work | "post a task: …" | `post_task` |
| Send it to the right person | "assign to … / auto-match" | `offer`, `assign`, `accept`, `decline` |
| Find your work | "what's on my plate / in flight?" | `find_tasks`, `activity` |
| Report progress | "log: …" | `log` (as you / as agent) |
| Get a review | "request review" / "review this" | `request_review`, review verdict |
| Steer mid-run | "push: <directive>" | `push` (+ Stop-gate hook) |
| Pause for your call | (agent) "needs your input" | `await_input` |
| See the board | "show the dashboard" | `dashboard` |
| Connect a tool | "configure GitHub/local" | `configure` |
| Link work to a task | open a PR with `Closes #<task>` | `request_review` |
| Go autonomous | set up a persona + schedule | persona config + cron |

---

*Plan-level document — describes intended user experience for the MVP enabler. No
implementation yet.*
