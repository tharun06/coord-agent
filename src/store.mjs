// Configured sources behind one adapter interface. Phase 1 ships gitfiles only;
// github / jira adapters slot in here later — the tool surface (src/tools.mjs)
// never changes. `find_tasks`/`activity` federate across every adapter.

import { gitFilesAdapter } from './adapters/gitfiles.mjs'

const FACTORIES = {
  gitfiles: gitFilesAdapter,
  // github: gitHubAdapter,   // Phase 3
  // jira:   jiraAdapter,     // out of scope for the MVP (see docs/AGENT-FABRIC-MVP.md)
}

export function createStore({
  sources = [{ type: 'gitfiles', id: 'local', root: 'coord', default: true }],
  identity = 'user',
  mode = 'attended', // 'attended' (a human is here) | 'persona' (autonomous)
  persona = null,
} = {}) {
  const list = sources && sources.length ? sources : [{ type: 'gitfiles', id: 'local', root: 'coord', default: true }]
  const adapters = list.map((s) => {
    const make = FACTORIES[s.type]
    if (!make) {
      throw new Error(`unknown source type "${s.type}" (Phase 1 supports: ${Object.keys(FACTORIES).join(', ')})`)
    }
    return make(s)
  })
  const byId = Object.fromEntries(adapters.map((a) => [a.sourceId, a]))
  const def = adapters.find((a) => list.find((s) => s.id === a.sourceId)?.default) || adapters[0]
  return { adapters, byId, def, identity, mode, persona, sources: list }
}
