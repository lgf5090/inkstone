#!/usr/bin/env node
import { writeFile } from 'node:fs/promises'

const args = process.argv.slice(2)
const command = args.shift() ?? 'help'
const flag = (name, fallback) => {
  const index = args.indexOf(`--${name}`)
  if (index === -1) return fallback
  return args[index + 1] ?? fallback
}
const base = (process.env.INKSTONE_URL ?? 'http://localhost:8788').replace(/\/$/, '') + '/api/development/icons'
const token = process.env.INKSTONE_TOKEN ?? ''
const headers = () => ({ Accept: 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) })

async function api(path, init = {}) {
  const response = await fetch(`${base}${path}`, { ...init, headers: { ...headers(), ...(init.body instanceof FormData ? {} : { 'Content-Type': 'application/json' }), ...(init.headers ?? {}) } })
  const payload = await response.json().catch(() => ({}))
  if (!response.ok) throw new Error(payload?.error?.message ?? `Request failed (${response.status})`)
  return payload.data ?? payload
}

async function main() {
  if (command === 'search') {
    const query = new URLSearchParams({ q: args.join(' '), limit: flag('limit', '30') })
    const page = await api(`/assets?${query.toString()}`)
    for (const item of page.items ?? []) console.log(`${item.id}\t${item.format}\t${item.width ?? '—'}x${item.height ?? '—'}\t${item.name}`)
    return
  }
  if (command === 'collections') {
    for (const collection of await api('/collections')) console.log(`${collection.id}\t${collection.slug}\t${collection.name}`)
    return
  }
  if (command === 'get') {
    const id = args[0]
    if (!id) throw new Error('Usage: inkstone-icons get <id> [--out file]')
    const detail = await api(`/assets/${id}`)
    const out = flag('out', '')
    if (out) {
      const raw = await fetch(detail.rawUrl.endsWith('/') ? detail.rawUrl : detail.rawUrl)
      if (!raw.ok) throw new Error(`Download failed (${raw.status})`)
      await writeFile(out, new Uint8Array(await raw.arrayBuffer()))
      console.log(`saved ${out}`)
    } else {
      console.log(JSON.stringify(detail, null, 2))
    }
    return
  }
  if (command === 'export') {
    const format = args[0] ?? 'zip'
    const ids = flag('ids', '').split(',').map((value) => value.trim()).filter(Boolean)
    if (!ids.length) throw new Error('Usage: inkstone-icons export <format> --ids id1,id2 [--out file]')
    const created = await api('/exports', { method: 'POST', body: JSON.stringify({ format, assetIds: ids }) })
    const out = flag('out', created.filename)
    const download = await fetch(`${base}/exports/${created.id}/download`, { headers: headers() })
    if (!download.ok) throw new Error(`Download failed (${download.status})`)
    await writeFile(out, new Uint8Array(await download.arrayBuffer()))
    console.log(`saved ${out}`)
    return
  }
  if (command === 'sprite') {
    const ids = flag('ids', '').split(',').map((value) => value.trim()).filter(Boolean)
    if (!ids.length) throw new Error('Usage: inkstone-icons sprite --ids id1,id2 [--out icons.zip]')
    const created = await api('/exports', { method: 'POST', body: JSON.stringify({ format: 'sprite_svg', assetIds: ids }) })
    const out = flag('out', created.filename)
    const download = await fetch(`${base}/exports/${created.id}/download`, { headers: headers() })
    if (!download.ok) throw new Error(`Download failed (${download.status})`)
    await writeFile(out, new Uint8Array(await download.arrayBuffer()))
    console.log(`saved ${out}`)
    return
  }
  if (command === 'sync') {
    const out = flag('out', 'icons-manifest.json')
    const page = await api('/assets?limit=200')
    await writeFile(out, JSON.stringify(page, null, 2))
    console.log(`saved ${out}`)
    return
  }
  console.log('Usage: inkstone-icons <search|get|collections|export|sprite|sync> [options]')
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error))
  process.exitCode = 1
})