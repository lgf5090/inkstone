export interface DavProperty {
  name: string
  value: string
  xmlns: string
}

interface PropertyRow { value: string }

const MAX_PROPERTIES = 100
const MAX_PROPERTY_CHARS = 4096
const LIVE_DAV_PROPERTIES = new Set([
  'displayname', 'creationdate', 'resourcetype', 'getcontentlength', 'getcontenttype',
  'getetag', 'getlastmodified', 'lockdiscovery', 'supportedlock',
])

export function escapeXml(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;')
}

function decodeXml(value: string): string {
  return value
    .replace(/&#x([0-9a-f]+);/gi, (raw, hex: string) => {
      const point = Number.parseInt(hex, 16)
      return point <= 0x10ffff ? String.fromCodePoint(point) : raw
    })
    .replace(/&#(\d+);/g, (raw, decimal: string) => {
      const point = Number(decimal)
      return point <= 0x10ffff ? String.fromCodePoint(point) : raw
    })
    .replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&gt;/g, '>').replace(/&lt;/g, '<').replace(/&amp;/g, '&')
}

function parseProperty(xml: string, inherited: Map<string, string>): DavProperty | null {
  const trimmed = xml.trim()
  const match = /^<([A-Za-z_][\w.-]*(?::[A-Za-z_][\w.-]*)?)([^>]*)>([\s\S]*?)<\/\1>$/i.exec(trimmed)
    ?? /^<([A-Za-z_][\w.-]*(?::[A-Za-z_][\w.-]*)?)([^>]*)\/\s*>$/i.exec(trimmed)
  if (!match) return null
  const name = match[1]!
  const attributes = match[2] ?? ''
  const prefix = name.includes(':') ? name.slice(0, name.indexOf(':')) : ''
  const xmlns = prefix
    ? new RegExp(`\\bxmlns:${prefix}\\s*=\\s*(["'])(.*?)\\1`, 'i').exec(attributes)?.[2] ?? inherited.get(prefix) ?? ''
    : new RegExp(`\\bxmlns\\s*=\\s*(["'])(.*?)\\1`, 'i').exec(attributes)?.[2] ?? inherited.get('') ?? ''
  const localName = name.split(':').pop()!.toLowerCase()
  if (xmlns === 'DAV:' && LIVE_DAV_PROPERTIES.has(localName)) return null
  const value = decodeXml((match[3] ?? '').replace(/<[^>]*>/g, '')).trim()
  if (value.length > MAX_PROPERTY_CHARS) return null
  return { name, value, xmlns }
}

export function parsePropertyUpdate(xml: string): { set: DavProperty[]; remove: DavProperty[]; rejected: string[] } {
  if (/<!DOCTYPE|<!ENTITY/i.test(xml)) throw new Error('Invalid property XML')
  const inherited = new Map<string, string>()
  for (const match of xml.matchAll(/\bxmlns(?::([A-Za-z_][\w.-]*))?\s*=\s*(["'])(.*?)\2/g)) {
    inherited.set(match[1] ?? '', match[3] ?? '')
  }
  const set: DavProperty[] = []
  const remove: DavProperty[] = []
  const rejected: string[] = []
  for (const action of ['set', 'remove'] as const) {
    const block = new RegExp(`<(?:[A-Za-z0-9_-]+:)?${action}\\b[^>]*>([\\s\\S]*?)<\\/(?:[A-Za-z0-9_-]+:)?${action}>`, 'i').exec(xml)?.[1] ?? ''
    const prop = /<(?:[A-Za-z0-9_-]+:)?prop\b[^>]*>([\s\S]*?)<\/(?:[A-Za-z0-9_-]+:)?prop>/i.exec(block)?.[1] ?? ''
    const elements = prop.match(/<[A-Za-z_][^>]*>[\s\S]*?<\/[A-Za-z_][^>]*>|<[A-Za-z_][^>]*\/\s*>/g) ?? []
    for (const element of elements) {
      const property = parseProperty(element, inherited)
      if (!property) {
        const name = /^<([A-Za-z_][\w.-]*(?::[A-Za-z_][\w.-]*)?)/.exec(element.trim())?.[1] ?? 'unknown'
        rejected.push(name)
      } else if (action === 'set') set.push(property)
      else remove.push({ ...property, value: '' })
    }
  }
  const unique = new Map<string, DavProperty>()
  for (const property of [...set, ...remove]) unique.set(property.name, property)
  if (unique.size > MAX_PROPERTIES) throw new Error('Too many properties')
  return { set, remove, rejected }
}

function parseStored(value: string): Record<string, DavProperty> {
  try {
    const parsed = JSON.parse(value) as unknown
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('invalid_imgbed_dav_properties')
    const out: Record<string, DavProperty> = {}
    for (const [key, item] of Object.entries(parsed)) {
      if (!item || typeof item !== 'object') continue
      const property = item as Partial<DavProperty>
      if (typeof property.name === 'string' && typeof property.value === 'string' && typeof property.xmlns === 'string') {
        out[key] = { name: property.name, value: property.value, xmlns: property.xmlns }
      }
    }
    return out
  } catch {
    throw new Error('invalid_imgbed_dav_properties')
  }
}

export async function getDavProperties(db: D1Database, path: string): Promise<Record<string, DavProperty>> {
  const row = await db.prepare('SELECT value FROM imgbed_dav_properties WHERE path = ?1').bind(path).first<PropertyRow>()
  return row ? parseStored(row.value) : {}
}

export async function getDavPropertiesForPaths(db: D1Database, paths: readonly string[]): Promise<Map<string, Record<string, DavProperty>>> {
  const out = new Map<string, Record<string, DavProperty>>()
  const unique = [...new Set(paths)]
  for (let offset = 0; offset < unique.length; offset += 80) {
    const chunk = unique.slice(offset, offset + 80)
    const placeholders = chunk.map((_, index) => `?${index + 1}`).join(',')
    const { results } = await db.prepare(
      `SELECT path, value FROM imgbed_dav_properties WHERE path IN (${placeholders})`,
    ).bind(...chunk).all<PropertyRow & { path: string }>()
    for (const row of results ?? []) out.set(row.path, parseStored(row.value))
  }
  return out
}

export async function saveDavProperties(db: D1Database, path: string, properties: Record<string, DavProperty>): Promise<void> {
  if (!Object.keys(properties).length) {
    await db.prepare('DELETE FROM imgbed_dav_properties WHERE path = ?1').bind(path).run()
    return
  }
  await db.prepare(
    `INSERT INTO imgbed_dav_properties (path, value, updated_at) VALUES (?1, ?2, ?3)
     ON CONFLICT(path) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
  ).bind(path, JSON.stringify(properties), Date.now()).run()
}

export async function deleteDavProperties(db: D1Database, path: string): Promise<void> {
  await db.prepare('DELETE FROM imgbed_dav_properties WHERE path = ?1').bind(path).run()
}

export async function moveDavProperties(db: D1Database, source: string, target: string): Promise<void> {
  await db.prepare('UPDATE imgbed_dav_properties SET path = ?2, updated_at = ?3 WHERE path = ?1')
    .bind(source, target, Date.now()).run()
}
