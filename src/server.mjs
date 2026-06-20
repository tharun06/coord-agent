#!/usr/bin/env node
// Thin MCP stdio server exposing the coord tools. All real logic lives in
// src/tools.mjs (unit-tested without the SDK). Identity is the user's own git
// identity — coord writes "as the user"; it owns and verifies nothing.

import { execSync } from 'node:child_process'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { Server } from '@modelcontextprotocol/sdk/server/index.js'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js'
import { createStore } from './store.mjs'
import { makeTools } from './tools.mjs'

function resolveIdentity() {
  if (process.env.COORD_USER) return process.env.COORD_USER
  try {
    return execSync('git config user.name', { encoding: 'utf8' }).trim() || 'user'
  } catch {
    return 'user'
  }
}

async function loadConfig() {
  const p = process.env.COORD_CONFIG || path.join(process.cwd(), 'coord.config.json')
  try {
    return JSON.parse(await fs.readFile(p, 'utf8'))
  } catch {
    return {}
  }
}

const TOOLS = [
  {
    name: 'configure',
    description: 'Register where tasks live (Phase 1: git-files). The server reads sources from coord.config.json at startup.',
    inputSchema: { type: 'object', properties: { sources: { type: 'array', items: { type: 'object' } } } },
  },
  {
    name: 'health',
    description: 'Health-check prerequisites: Node, MCP SDK, identity, and each configured source (gitfiles writable; a github source needs gh auth or a PAT).',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'post_task',
    description: 'Open a new task. Optionally pre-assign with assign_to.',
    inputSchema: {
      type: 'object',
      required: ['title'],
      properties: {
        title: { type: 'string' },
        details: { type: 'string' },
        needs: { type: 'array', items: { type: 'string' }, description: 'capabilities a doer needs' },
        assign_to: { type: 'string' },
      },
    },
  },
  {
    name: 'find_tasks',
    description: 'Discover tasks across all configured sources. Filter by status, tag (capability), or mine.',
    inputSchema: {
      type: 'object',
      properties: { status: { type: 'string' }, tag: { type: 'string' }, mine: { type: 'boolean' } },
    },
  },
  {
    name: 'accept',
    description: 'Accept a task — sets it in_progress and assigns it to you (the handshake commitment point).',
    inputSchema: { type: 'object', required: ['task'], properties: { task: { type: 'string' } } },
  },
  {
    name: 'log',
    description: 'Append a progress/message entry. as: "user" (default, attended) or "agent" (autonomous persona).',
    inputSchema: {
      type: 'object',
      required: ['task', 'message'],
      properties: {
        task: { type: 'string' },
        message: { type: 'string' },
        kind: { type: 'string', enum: ['note', 'milestone', 'blocked', 'review', 'message'] },
        as: { type: 'string', enum: ['user', 'agent'] },
      },
    },
  },
  {
    name: 'read',
    description: 'Read a task thread oldest→newest. Pass after=<cursor> to get only newer entries (never miss or re-handle).',
    inputSchema: { type: 'object', required: ['task'], properties: { task: { type: 'string' }, after: { type: 'number' } } },
  },
  {
    name: 'activity',
    description: 'Recently-touched tasks across all sources — where the work is going on, and who is on it.',
    inputSchema: { type: 'object', properties: { limit: { type: 'number' } } },
  },
]

async function main() {
  const cfg = await loadConfig()
  const store = createStore({
    sources: cfg.sources,
    identity: resolveIdentity(),
    mode: process.env.COORD_MODE || cfg.mode || 'attended',
    persona: process.env.COORD_PERSONA || cfg.persona || null,
  })
  const tools = makeTools(store)

  const server = new Server({ name: 'agent-coord', version: '0.1.0' }, { capabilities: { tools: {} } })

  server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: TOOLS }))
  server.setRequestHandler(CallToolRequestSchema, async (req) => {
    const fn = tools[req.params.name]
    if (!fn) return { isError: true, content: [{ type: 'text', text: `unknown tool: ${req.params.name}` }] }
    try {
      const result = await fn(req.params.arguments || {})
      return { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }] }
    } catch (e) {
      return { isError: true, content: [{ type: 'text', text: `error: ${e?.message || e}` }] }
    }
  })

  await server.connect(new StdioServerTransport())
}

main().catch((e) => {
  console.error(e)
  process.exit(1)
})
