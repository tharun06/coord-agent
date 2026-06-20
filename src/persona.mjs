// Loads a persona definition from personas/<id>.md — the standing prompt that
// drives the agent when it runs autonomously (no human present). Personas are
// DATA, not code, so they live in ../personas (override with COORD_PERSONA_DIR).

import { promises as fs } from 'node:fs'
import path from 'node:path'
import url from 'node:url'

const here = path.dirname(url.fileURLToPath(import.meta.url))
const defaultDir = path.join(here, '..', 'personas')

// Minimal YAML-ish frontmatter parser: `key: value`, and `key: [a, b]` lists.
function parseFrontmatter(text) {
  const m = text.match(/^---\n([\s\S]*?)\n---\n?([\s\S]*)$/)
  if (!m) return { meta: {}, body: text.trim() }
  const meta = {}
  for (const line of m[1].split('\n')) {
    const i = line.indexOf(':')
    if (i < 0) continue
    const k = line.slice(0, i).trim()
    let v = line.slice(i + 1).trim()
    if (v.startsWith('[') && v.endsWith(']')) {
      v = v.slice(1, -1).split(',').map((s) => s.trim()).filter(Boolean)
    }
    meta[k] = v
  }
  return { meta, body: m[2].trim() }
}

export async function loadPersona(id, { dir = process.env.COORD_PERSONA_DIR || defaultDir } = {}) {
  if (!id) return null
  const file = path.join(dir, `${id}.md`)
  try {
    const text = await fs.readFile(file, 'utf8')
    const { meta, body } = parseFrontmatter(text)
    return {
      id: meta.id || id,
      capabilities: Array.isArray(meta.capabilities) ? meta.capabilities : [],
      voice: meta.voice || 'agent',
      standingPrompt: body,
      file,
    }
  } catch (e) {
    if (e.code === 'ENOENT') return { id, capabilities: [], voice: 'agent', standingPrompt: '', missing: true, file }
    throw e
  }
}
