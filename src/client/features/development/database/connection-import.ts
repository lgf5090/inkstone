export interface ImportedConnection {
  name: string
  driver: string
  kind: 'turso' | 'unsupported'
  url: string
  token: string
  reason?: 'missing_token' | 'unsupported_driver' | 'sqlite_local'
}

export interface ParsedConnectionImport {
  entries: ImportedConnection[]
  format: 'dbeaver' | 'navicat' | 'unknown'
}

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

function normalizeUrl(value: string): string {
  return value.replace(/^jdbc:/i, '').trim()
}

function classify(name: string, driver: string, urlValue: string, token: string): ImportedConnection {
  const url = normalizeUrl(urlValue)
  const driverLower = driver.toLowerCase()
  const nameLower = name.toLowerCase()
  if (/^(libsql|wss?|https?):\/\//i.test(url) && (/turso|libsql/.test(driverLower) || /turso|libsql/.test(nameLower))) {
    return { name, driver, kind: token ? 'turso' : 'unsupported', url, token, ...(token ? {} : { reason: 'missing_token' as const }) }
  }
  if (/sqlite/.test(driverLower) || /\.(db|sqlite|sqlite3)$/i.test(url)) {
    return { name, driver, kind: 'unsupported', url, token, reason: 'sqlite_local' }
  }
  return { name, driver, kind: 'unsupported', url, token, reason: 'unsupported_driver' }
}

function parseDbeaverJson(value: unknown): ImportedConnection[] {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return []
  const connections = (value as Record<string, unknown>).connections
  if (!connections || typeof connections !== 'object' || Array.isArray(connections)) return []
  const entries: ImportedConnection[] = []
  for (const raw of Object.values(connections as Record<string, unknown>)) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) continue
    const record = raw as Record<string, unknown>
    const config = record.configuration && typeof record.configuration === 'object' && !Array.isArray(record.configuration)
      ? record.configuration as Record<string, unknown>
      : {}
    const name = text(record.name) || text(config.database) || 'connection'
    const driver = text(record.driver)
    const url = text(config.url) || (text(config.host) && text(config.port) && text(config.database) ? `${text(config.host)}:${text(config.port)}/${text(config.database)}` : '')
    const token = text(config.password) || text(config.authToken)
    entries.push(classify(name, driver, url, token))
  }
  return entries
}

function decodeXml(value: string): string {
  return value
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')
}

function parseAttributes(tag: string): Record<string, string> {
  const attrs: Record<string, string> = {}
  const pattern = /([A-Za-z_:][\w:.-]*)\s*=\s*"([^"]*)"/g
  let match: RegExpExecArray | null
  while ((match = pattern.exec(tag)) !== null) attrs[match[1]] = decodeXml(match[2])
  return attrs
}

function parseNavicatXml(content: string): ImportedConnection[] {
  const entries: ImportedConnection[] = []
  const pattern = /<Connection\b[^>]*>/gi
  let match: RegExpExecArray | null
  while ((match = pattern.exec(content)) !== null) {
    const attrs = parseAttributes(match[0])
    const name = attrs.ConnectionName || attrs.Name || attrs.Name2 || 'connection'
    const driver = attrs.ConnType || attrs.Driver || attrs.Type || ''
    const url = attrs.Uri || attrs.Url || attrs.Host || ''
    const token = attrs.Password || attrs.Token || attrs.SSHKey || ''
    entries.push(classify(name, driver, url, token))
  }
  return entries
}

export function parseConnectionExport(content: string): ParsedConnectionImport {
  const trimmed = content.trim()
  if (!trimmed) return { entries: [], format: 'unknown' }
  if (trimmed.startsWith('{')) {
    try {
      return { entries: parseDbeaverJson(JSON.parse(trimmed)), format: 'dbeaver' }
    } catch {
      return { entries: [], format: 'unknown' }
    }
  }
  if (trimmed.startsWith('<')) {
    return { entries: parseNavicatXml(trimmed), format: 'navicat' }
  }
  return { entries: [], format: 'unknown' }
}