---
name: coord-gate
description: When a coord task needs a human to steer — something critical, ambiguous, irreversible, or policy-gated — pause and ask clearly instead of guessing. Use whenever you are about to take an irreversible or high-stakes action, you are unsure, you hit a blocker, or a task is marked needs_human.
---

# Human gate — wait, don't guess

Some decisions must not be made autonomously. When you hit one, **park the task and
ask the human with a clear output** — never guess.

## When to gate (escalate)

- **explicit_blocked** — missing a credential, a contradiction, or you genuinely
  can't proceed.
- **low_confidence** — you're unsure which option is right and getting it wrong is
  costly.
- **irreversible** — the action can't be cheaply undone: `git push --force`, `rm -rf`,
  a production deploy, sending money or email, deleting data.
- **policy_gated** — the task touches anything in `gates.deny` / `gates.needs` /
  `gates.paths` from config (e.g. `needs:[prod]`, files under a gated path).

Before doing any action that matches `gates.deny`, you MUST gate — even if you feel
confident.

## How to gate

Call `coord.await_input` with a **clear, decision-ready** question:

```
coord.await_input({
  task: "<id>",
  trigger: "low_confidence",
  question: "Migrate users_v2 or users_legacy?",
  why: "Migration is irreversible and the ticket names neither schema.",
  options: ["users_v2", "users_legacy", "abort"],
  recommend: "users_v2",
  recommend_why: "it's referenced by the open PR #214"
})
```

This sets the task to `needs_human` and records the question (idempotent — re-asking
an open question is a no-op, so you never spam the human).

## Surface it clearly

Render the parked question in this exact shape so the human can decide at a glance:

```
⛔ NEEDS YOU — <task> "<title>"   (waiting <age> · <who>)
WHY:       <trigger> — <why>
ASK:       <question>
OPTIONS:   [opt1] · [opt2] · [opt3]
RECOMMEND: <recommend> — <recommend_why>
ANSWER:    coord.resolve_input(task:"<task>", answer:"<choice>")
```

- **Attended** (a human is in the session): print the block and **stop** — wait for
  their reply in chat, then call `coord.resolve_input` on their behalf.
- **Headless / loop**: the task is parked (`needs_human`); move on to other work.
  The human sees it next time they run `coord.pending_inputs` or start a session
  (the SessionStart hook surfaces parked questions automatically).

## Resume

When the human answers, `coord.resolve_input(task, answer)` appends their decision
(attributed to them) and resumes the task (`in_progress`, or `open`/`done`). Then
`coord.read(task, after=<cursor>)` shows you only the new answer — continue from
exactly where you parked. Never act on a gated decision without a recorded answer.
