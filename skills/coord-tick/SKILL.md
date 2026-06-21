---
name: coord-tick
description: Run one coordination tick for a long-running / orchestrator agent — poll the coord store, dispatch a sub-agent per claimed task, keep leases fresh, and escalate to a human instead of guessing. Use when "the loop fired", "run a coord tick", "poll coord", or on a scheduled/headless run.
---

# Coordination tick (orchestrator loop body)

You are the **orchestrator**. Your job each tick is to **coordinate, not to do the
task work yourself** — you dispatch sub-agents and keep the board moving. A tick is
idempotent: it's safe to run again; you act off coord state, not memory.

## The tick

1. **Sync & survey.** `coord.find_tasks({ mine: true })` and
   `coord.find_tasks({ status: "open" })`. (Reads pull the shared branch first.)
2. **Handle parked questions.** `coord.pending_inputs({ mine: true })` — if any are
   answered (no longer pending) the task is back to `in_progress`; if still pending,
   **skip it** (it's waiting on a human — do not spin).
3. **Pick up new open work** that matches you (`needs ⊆ your capabilities`, manager
   accepted): `coord.accept(task)`.
4. **Dispatch a sub-agent per task — one worker, never two.**
   - `coord.lease_acquire({ task, ttl_sec: 600, worker: "<id>" })`. If `{busy}` →
     a worker is already on it; **do not spawn another**. Skip.
   - On `{ok, token}` → spawn a sub-agent (your Task/Agent tool, or `claude -p`) to
     do the actual work. Pass it: the task id, the lease **token**, and the contract
     below. Don't do the task work in this tick — stay responsive.
5. **Keep long work alive.** For a task whose worker is still running from a prior
   tick, `coord.lease_renew({ task, token })` so its claim doesn't expire. If a
   lease has gone stale (worker died), it becomes re-dispatchable — re-dispatch.
6. **Gate, don't guess.** Before any irreversible / policy-gated action (see the
   `human-gate` skill), `coord.await_input(...)` and move on. Never push, deploy,
   delete, or spend without a recorded human answer.
7. **Advance.** Sub-agents write their results via `coord.lease_release(outcome)` or
   `coord.log` milestones; the next tick reads them with `coord.read(task, after=cursor)`
   and routes them (e.g. a `review` outcome → request/await review or human gate).

Respect `dispatch.max_inflight` — don't exceed that many live leases at once.

## The sub-agent contract (inject into the worker's prompt)

> You are the worker for coord task `<task>`. You hold lease token `<token>`. Do the
> work. Log progress with `coord.log(task, message, kind:"milestone")`. When done,
> call `coord.lease_release(task, token, outcome:"done"|"review"|"blocked", message)`.
> If you hit something irreversible or you're unsure, call `coord.await_input(...)`
> and stop — do NOT guess. You are the worker: never `accept` or re-dispatch.

## Coexistence with a human

If a human is working attended on this identity, the SessionStart context will say
so; defer to them — they hold the tasks they've taken (claims/leases prevent
double-work). When idle (nothing new), do nothing and let the schedule back off.
