#!/usr/bin/env node
import readline from 'node:readline'

const base = (process.env.INKSTONE_URL ?? 'http://localhost:8788').replace(/\/$/, '') + '/api/development/icons'
const token = process.env.INKSTONE_TOKEN ?? ''
const headers = () => ({ Accept: 'application/json', 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) })

async function call(path, init = {}) {
  const response = await fetch(`${base}${path}`, { ...init, headers: headers() })
  const payload = await response.json().catch(() => ({}))
  if (!response.ok) throw new Error(payload?.error?.message ?? `Request failed (${response.status})`)
  return payload.data ?? payload
}

const tools = [
  {
    name: 'search_icons',
    description: 'Search icons in the Inkstone icon library',
    inputSchema: { type: 'object', properties: { query: { type: 'string' }, limit: { type: 'number' } }, required: ['query'] },
  },
  {
    name: 'get_icon_svg',
    description: 'Get the SVG markup and metadata of an icon',
    inputSchema: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] },
  },
  {
    name: 'list_collections',
    description: 'List icon collections',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'export_icons',
    description: 'Create an export bundle and return its download URL',
    inputSchema: { type: 'object', properties: { format: { type: 'string' }, assetIds: { type: 'array', items: { type: 'string' } } }, required: ['format', 'assetIds'] },
  },
]

async function runTool(name, args) {
  if (name === 'search_icons') {
    const params = new URLSearchParams({ q: String(args.query ?? ''), limit: String(args.limit ?? 30) })
    const page = await call(`/assets?${params.toString()}`)
    return { content: [{ type: 'text', text: JSON.stringify(page.items ?? []) }] }
  }
  if (name === 'get_icon_svg') {
    const detail = await call(`/assets/${encodeURIComponent(String(args.id ?? ''))}`)
    let svg = ''
    if (detail.format === 'svg') {
      const response = await fetch(detail.rawUrl)
      svg = response.ok ? await response.text() : ''
    }
    return { content: [{ type: 'text', text: JSON.stringify({ ...detail, svg }) }] }
  }
  if (name === 'list_collections') {
    return { content: [{ type: 'text', text: JSON.stringify(await call('/collections')) }] }
  }
  if (name === 'export_icons') {
    const created = await call('/exports', { method: 'POST', body: JSON.stringify({ format: args.format, assetIds: args.assetIds }) })
    return { content: [{ type: 'text', text: JSON.stringify(created) }] }
  }
  throw new Error(`Unknown tool: ${name}`)
}

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity })
rl.on('line', async (line) => {
  if (!line.trim()) return
  let request
  try {
    request = JSON.parse(line)
  } catch {
    return
  }
  if (request.id === undefined) return
  try {
    if (request.method === 'initialize') {
      process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: request.id, result: { protocolVersion: '2024-11-05', capabilities: { tools: {} }, serverInfo: { name: 'inkstone-icons', version: '1.0.0' } } }) + '\n')
      return
    }
    if (request.method === 'tools/list') {
      process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: request.id, result: { tools } }) + '\n')
      return
    }
    if (request.method === 'tools/call') {
      const result = await runTool(request.params?.name, request.params?.arguments ?? {})
      process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: request.id, result }) + '\n')
      return
    }
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: request.id, error: { code: -32601, message: 'Method not found' } }) + '\n')
  } catch (error) {
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: request.id, error: { code: -32000, message: error instanceof Error ? error.message : 'Tool failed' } }) + '\n')
  }
})