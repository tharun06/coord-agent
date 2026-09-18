---
name: coord-persona
description: Create or edit a coord persona — capture how a user wants their agent(s) to behave (role, capabilities, and standing preferences) and write it as a personas/<id>.md the agent loads in autonomous mode. Use when the user wants their own persona, to override the default manager/engineer, or to guide an agent on their preferences.
---

# Create / edit a coord persona

A persona is a standing prompt that drives the agent on a loop or when the user is
away — and it's the place to capture a user's preferences ("always prefer X, never
Y, review like this"). Walk the user through making theirs. Be brief and confirm.

1. **Purpose → id.** Ask what this persona is for (e.g. "my manager", "Linux build
   engineer"). Derive a short kebab-case `id` (e.g. `pavan-manager`).

2. **Capabilities.** Ask which kinds of work it should pick up (e.g. `build:linux`,
   `review:swift`) — these match a task's `needs`.

3. **Preferences (the heart).** Ask how they want this agent to behave: priorities,
   what to always/never do, review standards, tone, escalation rules. This becomes
   the body (the standing prompt). Keep the shared etiquette — accept before work,
   append-only, escalate via `await_input`, never act on an irreversible/`gates.deny`
   action without a human answer — and layer their preferences on top.

4. **Where to save** — ask:
   - **Team default** (shared, committed) → `personas/<id>.md` in the repo.
   - **Just me / override** (private, not committed) → their personal folder
     `$COORD_PERSONA_DIR` (else suggest `~/.config/coord-agent/personas/<id>.md` and
     have them set `COORD_PERSONA_DIR` to it). A persona there with the **same id** as
     a repo one overrides it for that user only.

   Write the file with `Write`: frontmatter (`id`, `capabilities`, `voice: agent`)
   then the standing prompt as the body. Match an existing one's shape — see
   `personas/manager.md` / `personas/engineer.md`.

5. **Activate (optional).** Offer to make it active: `coord.set_profile(persona: "<id>")`
   (and `mode: "persona"` for autonomous runs). Confirm with `coord.whoami` or
   `npm run doctor` that it loaded.

**To edit / override an existing persona** (e.g. the default manager): read it, apply
the user's changes, and write it back — to `personas/<id>.md` to change it for
everyone, or to their personal `COORD_PERSONA_DIR` (same id) to override it just for
them.

Don't put secrets in a persona — keep it to behavior and preferences.
