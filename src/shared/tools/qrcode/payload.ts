import type {
  QrContentType,
  QrEmailContent,
  QrGeoContent,
  QrMeCardContent,
  QrPhoneContent,
  QrVCardContent,
  QrVEventContent,
  QrWifiContent,
} from './types'

/** The structured inputs every content form writes into the workbench store. */
export interface QrContentState {
  textContent: string
  urlContent: string
  wifiContent: QrWifiContent
  vcardContent: QrVCardContent
  emailContent: QrEmailContent
  phoneContent: QrPhoneContent
  geoContent?: QrGeoContent
  veventContent?: QrVEventContent
  mecardContent?: QrMeCardContent
}

export type QrContentPatch = Partial<QrContentState>

/** vCard TEXT values escape backslash, comma, semicolon and colon before they join a line. */
export function escapeVCardText(value: string): string {
  return value
    .replace(/\\/g, '\\\\')
    .replace(/,/g, '\\,')
    .replace(/;/g, '\\;')
    .replace(/:/g, '\\:')
    .replace(/\r?\n/g, '\\n')
}

function unescapeVCardText(value: string): string {
  return value.replace(/\\([\\,;:nN])/g, (_match, ch: string) =>
    ch === 'n' || ch === 'N' ? '\n' : ch
  )
}

/** Payload fields are line-oriented, so a break typed into a value would forge extra fields. */
export function toSingleLine(value: string): string {
  return value.replace(/[\r\n]+/g, ' ')
}

function isHanText(value: string): boolean {
  return /[\p{Script=Han}]/u.test(value)
}

export function encodeQrData(type: QrContentType, state: QrContentState): string {
  switch (type) {
    case 'text':
      return state.textContent.trim()
    case 'url': {
      const url = state.urlContent.trim()
      if (!url) return ''
      const withScheme = /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(url) ? url : `https://${url}`
      try {
        // Parsing percent-encodes spaces and punycodes international hosts; a bare space truncates the
        // payload on several readers, so the encoded form is the one that survives the round trip.
        return new URL(withScheme).toString()
      } catch {
        return withScheme
      }
    }
    case 'wifi': {
      const { ssid, password, encryption, hidden } = state.wifiContent
      if (!ssid.trim()) return ''
      const enc = encryption === 'none' ? 'nopass' : encryption.toUpperCase()
      const esc = (val: string) => toSingleLine(val).replace(/([\\;,:"])/g, '\\$1')
      return `WIFI:S:${esc(ssid)};T:${enc};P:${esc(password || '')};H:${hidden ? 'true' : 'false'};;`
    }
    case 'vcard': {
      const vcard = state.vcardContent || {}
      const firstName = toSingleLine(vcard.firstName || '').trim()
      const lastName = toSingleLine(vcard.lastName || '').trim()
      const phone = toSingleLine(vcard.phone || '').trim()
      const mobile = toSingleLine(vcard.mobile || '').trim()
      const email = toSingleLine(vcard.email || '').trim()
      const organization = toSingleLine(vcard.organization || '').trim()
      const title = toSingleLine(vcard.title || '').trim()
      const url = toSingleLine(vcard.url || '').trim()
      const address = toSingleLine(vcard.address || '').trim()
      // Surname-then-given with no space is how a Han reader signs a card; everyone else expects the
      // two parts separated, which blind concatenation never gives them.
      const nameParts = [lastName, firstName].filter(Boolean)
      const fullName = !nameParts.length
        ? ''
        : isHanText(lastName + firstName)
          ? lastName + firstName
          : nameParts.join(' ')
      if (!fullName && !phone && !email && !mobile) return ''
      const lines = [
        'BEGIN:VCARD',
        fullName ? `FN:${escapeVCardText(fullName)}` : '',
        `N:${escapeVCardText(lastName)};${escapeVCardText(firstName)};;;`,
        organization ? `ORG:${escapeVCardText(organization)}` : '',
        title ? `TITLE:${escapeVCardText(title)}` : '',
        phone ? `TEL;TYPE=WORK,VOICE:${escapeVCardText(phone)}` : '',
        mobile ? `TEL;TYPE=CELL,VOICE:${escapeVCardText(mobile)}` : '',
        email ? `EMAIL;TYPE=PREF,INTERNET:${escapeVCardText(email)}` : '',
        url ? `URL:${escapeVCardText(url)}` : '',
        address ? `ADR;TYPE=WORK:;;${escapeVCardText(address)};;;;` : '',
        'END:VCARD',
      ].filter(Boolean)
      return lines.join('\n')
    }
    case 'email': {
      const email = state.emailContent || {}
      const to = toSingleLine(email.to || '').trim().replace(/\s+/g, '')
      if (!to) return ''
      // RFC 6068 keeps the addr-spec literal and writes a space as %20; URLSearchParams percent-encodes
      // the @ and spells spaces '+', which several readers hand to the mail app as typed.
      const params: string[] = []
      const subject = email.subject?.trim()
      const body = email.body?.trim()
      if (subject) params.push(`subject=${encodeURIComponent(subject)}`)
      if (body) params.push(`body=${encodeURIComponent(body)}`)
      return `mailto:${to}${params.length ? `?${params.join('&')}` : ''}`
    }
    case 'phone': {
      const content = state.phoneContent || {}
      const phone = toSingleLine(content.phone || '').trim()
      if (!phone) return ''
      const message = toSingleLine(content.message || '').trim()
      if (message) return `smsto:${phone}:${message}`
      return `tel:${phone}`
    }
    case 'geo': {
      const geo = state.geoContent || { latitude: '', longitude: '' }
      const lat = toSingleLine(geo.latitude || '').trim()
      const lng = toSingleLine(geo.longitude || '').trim()
      if (!lat || !lng) return ''
      const label = toSingleLine(geo.label || '').trim()
      return `geo:${lat},${lng}${label ? `?q=${lat},${lng}(${label.replace(/[()]/g, ' ')})` : ''}`
    }
    case 'vevent': {
      const ev = state.veventContent || { title: '' }
      const title = toSingleLine(ev.title || '').trim()
      if (!title) return ''
      const lines = [
        'BEGIN:VCALENDAR',
        'VERSION:2.0',
        'BEGIN:VEVENT',
        `SUMMARY:${escapeVCardText(title)}`,
        ev.location?.trim() ? `LOCATION:${escapeVCardText(toSingleLine(ev.location.trim()))}` : '',
        ev.start ? `DTSTART:${toIcsDate(ev.start)}` : '',
        ev.end ? `DTEND:${toIcsDate(ev.end)}` : '',
        ev.description?.trim() ? `DESCRIPTION:${escapeVCardText(ev.description.trim())}` : '',
        'END:VEVENT',
        'END:VCALENDAR',
      ].filter(Boolean)
      return lines.join('\n')
    }
    case 'mecard': {
      const card = state.mecardContent || { name: '' }
      const name = toSingleLine(card.name || '').trim()
      if (!name) return ''
      const esc = (val: string) => toSingleLine(val).replace(/([\\;:])/g, '\\$1')
      const parts = [
        `N:${esc(name)}`,
        card.phone?.trim() ? `TEL:${esc(card.phone.trim())}` : '',
        card.email?.trim() ? `EMAIL:${esc(card.email.trim())}` : '',
        card.company?.trim() ? `ORG:${esc(card.company.trim())}` : '',
        card.address?.trim() ? `ADR:${esc(card.address.trim())}` : '',
        card.url?.trim() ? `URL:${esc(card.url.trim())}` : '',
      ].filter(Boolean)
      return `MECARD:${parts.join(';')};;`
    }
    default:
      return state.textContent.trim()
  }
}

function toIcsDate(value: string): string {
  const compact = value.replace(/[-:]/g, '').replace(/\.\d+/, '').trim()
  const digits = compact.replace(/[^0-9TZ]/gi, '')
  if (/^\d{8}T\d{4,6}/.test(digits)) {
    const date = digits.slice(0, 8)
    const time = digits.slice(9).padEnd(6, '0').slice(0, 6)
    return `${date}T${time}`
  }
  if (/^\d{8}$/.test(digits)) return digits
  return compact
}

function fromIcsDate(value: string): string {
  const m = /^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2}))?/.exec(value.trim())
  if (!m) return value.trim()
  return m[4] ? `${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}` : `${m[1]}-${m[2]}-${m[3]}`
}

/** Splits an escaped payload on a delimiter, ignoring delimiters preceded by a backslash. */
function splitEscaped(value: string, delimiter: string): string[] {
  const parts: string[] = []
  let current = ''
  for (let i = 0; i < value.length; i++) {
    const ch = value[i]
    if (ch === '\\' && i + 1 < value.length) {
      current += ch + value[i + 1]
      i++
      continue
    }
    if (ch === delimiter) {
      parts.push(current)
      current = ''
      continue
    }
    current += ch
  }
  parts.push(current)
  return parts
}

function unescapeWifiValue(value: string): string {
  return value.replace(/\\([\\;,:"])/g, '$1')
}

export function parseWifiPayload(raw: string): QrWifiContent | null {
  const trimmed = raw.trim()
  if (!/^WIFI:/i.test(trimmed)) return null
  const body = trimmed.slice(5)
  const fields: Record<string, string> = {}
  for (const part of splitEscaped(body, ';')) {
    if (!part) continue
    const sep = part.indexOf(':')
    if (sep <= 0) continue
    fields[part.slice(0, sep).toUpperCase()] = unescapeWifiValue(part.slice(sep + 1))
  }
  const ssid = fields.S || ''
  if (!ssid) return null
  const rawType = (fields.T || 'WPA').toUpperCase()
  const encryption: QrWifiContent['encryption'] =
    rawType === 'NOPASS' ? 'none' : rawType === 'WEP' ? 'WEP' : 'WPA'
  return {
    ssid,
    password: fields.P || '',
    encryption,
    hidden: (fields.H || '').toLowerCase() === 'true',
  }
}

export function parseVCardPayload(raw: string): QrVCardContent | null {
  if (!/BEGIN:VCARD/i.test(raw)) return null
  // Folded lines start with a space or tab and continue the previous property.
  const unfolded = raw.replace(/\r\n/g, '\n').replace(/\n[ \t]/g, '')
  const vcard: QrVCardContent = { firstName: '', lastName: '' }
  let hasName = false
  for (const line of unfolded.split('\n')) {
    const sep = line.indexOf(':')
    if (sep <= 0) continue
    const head = line.slice(0, sep).toUpperCase()
    const value = line.slice(sep + 1)
    const prop = head.split(';')[0]
    if (prop === 'N') {
      const [lastName = '', firstName = ''] = splitEscaped(value, ';').map((part) =>
        unescapeVCardText(part)
      )
      vcard.lastName = lastName
      vcard.firstName = firstName
      hasName = true
    } else if (prop === 'FN') {
      const fn = unescapeVCardText(value)
      if (!hasName && fn) {
        const parts = fn.split(/\s+/)
        if (parts.length > 1) {
          vcard.firstName = parts.slice(0, -1).join(' ')
          vcard.lastName = parts[parts.length - 1]
        } else {
          vcard.firstName = fn
        }
      }
    } else if (prop === 'ORG') {
      vcard.organization = unescapeVCardText(value)
    } else if (prop === 'TITLE') {
      vcard.title = unescapeVCardText(value)
    } else if (prop === 'TEL') {
      const tel = unescapeVCardText(value)
      if (head.includes('CELL')) {
        if (!vcard.mobile) vcard.mobile = tel
      } else if (!vcard.phone) {
        vcard.phone = tel
      }
    } else if (prop === 'EMAIL') {
      if (!vcard.email) vcard.email = unescapeVCardText(value)
    } else if (prop === 'URL') {
      vcard.url = unescapeVCardText(value.trim())
    } else if (prop === 'ADR') {
      const parts = splitEscaped(value, ';').map((part) => unescapeVCardText(part))
      const street = parts[2] || parts.filter(Boolean).join(' ')
      if (street) vcard.address = street
    }
  }
  return vcard
}

export function parseMailtoPayload(raw: string): QrEmailContent | null {
  const trimmed = raw.trim()
  if (!/^mailto:/i.test(trimmed)) return null
  const rest = trimmed.slice(7)
  const [toPart, queryPart] = rest.split('?')
  const to = decodeURIComponent(toPart || '')
  if (!to) return null
  const email: QrEmailContent = { to }
  if (queryPart) {
    for (const pair of queryPart.split('&')) {
      const idx = pair.indexOf('=')
      const key = (idx >= 0 ? pair.slice(0, idx) : pair).toLowerCase()
      const rawValue = idx >= 0 ? pair.slice(idx + 1) : ''
      try {
        const value = decodeURIComponent(rawValue)
        if (key === 'subject') email.subject = value
        if (key === 'body') email.body = value
      } catch {
        // A malformed percent escape leaves that field empty rather than dropping the whole address.
      }
    }
  }
  return email
}

export function parsePhonePayload(raw: string): QrPhoneContent | null {
  const trimmed = raw.trim()
  const sms = /^(?:smsto|sms):([^:&?]+)(?:[:&?](.*))?$/i.exec(trimmed)
  if (sms) {
    const rest = sms[2] ?? ''
    const bodyMatch = /(?:^|&)body=([^&]*)/i.exec(rest)
    let message = rest
    if (bodyMatch) {
      try {
        message = decodeURIComponent(bodyMatch[1].replace(/\+/g, ' '))
      } catch {
        message = bodyMatch[1]
      }
    }
    return { phone: sms[1].trim(), message }
  }
  const tel = /^tel:(.+)$/i.exec(trimmed)
  if (tel) return { phone: tel[1].trim() }
  return null
}

export interface ParsedQrPayload {
  contentType: QrContentType
  state: QrContentPatch
  /** True when the raw value matched the structured syntax of its type and was decoded into fields. */
  structured: boolean
}

/**
 * Turns a stored or scanned raw payload back into the structured form state that produced it.
 * Structured types that fail to parse degrade to plain text instead of restoring an empty form.
 */
export function parseQrPayload(type: QrContentType, raw: string): ParsedQrPayload {
  switch (type) {
    case 'url':
      return { contentType: 'url', state: { urlContent: raw }, structured: true }
    case 'text':
      return { contentType: 'text', state: { textContent: raw }, structured: true }
    case 'wifi': {
      const wifi = parseWifiPayload(raw)
      if (wifi) return { contentType: 'wifi', state: { wifiContent: wifi }, structured: true }
      return { contentType: 'text', state: { textContent: raw }, structured: false }
    }
    case 'vcard': {
      const vcard = parseVCardPayload(raw)
      if (vcard) return { contentType: 'vcard', state: { vcardContent: vcard }, structured: true }
      return { contentType: 'text', state: { textContent: raw }, structured: false }
    }
    case 'email': {
      const email = parseMailtoPayload(raw)
      if (email) return { contentType: 'email', state: { emailContent: email }, structured: true }
      return { contentType: 'text', state: { textContent: raw }, structured: false }
    }
    case 'phone': {
      const phone = parsePhonePayload(raw)
      if (phone) return { contentType: 'phone', state: { phoneContent: phone }, structured: true }
      return { contentType: 'text', state: { textContent: raw }, structured: false }
    }
    case 'geo': {
      const geo = parseGeoPayload(raw)
      if (geo) return { contentType: 'geo', state: { geoContent: geo }, structured: true }
      return { contentType: 'text', state: { textContent: raw }, structured: false }
    }
    case 'vevent': {
      const vevent = parseVEventPayload(raw)
      if (vevent) return { contentType: 'vevent', state: { veventContent: vevent }, structured: true }
      return { contentType: 'text', state: { textContent: raw }, structured: false }
    }
    case 'mecard': {
      const mecard = parseMeCardPayload(raw)
      if (mecard) return { contentType: 'mecard', state: { mecardContent: mecard }, structured: true }
      return { contentType: 'text', state: { textContent: raw }, structured: false }
    }
  }
}

/** Guesses the content type of pasted or scanned text so the workbench can switch to the right form. */
export function detectQrContentType(raw: string): QrContentType {
  const text = raw.trim()
  if (/^WIFI:/i.test(text) && parseWifiPayload(text)) return 'wifi'
  if (/^BEGIN:VCARD/i.test(text) && parseVCardPayload(text)) return 'vcard'
  if (/^mailto:/i.test(text) && parseMailtoPayload(text)) return 'email'
  if (/^(?:smsto|sms|tel):/i.test(text) && parsePhonePayload(text)) return 'phone'
  if (/^geo:/i.test(text) && parseGeoPayload(text)) return 'geo'
  if (/^BEGIN:(?:VCALENDAR|VEVENT)/i.test(text) && parseVEventPayload(text)) return 'vevent'
  if (/^MECARD:/i.test(text) && parseMeCardPayload(text)) return 'mecard'
  if (/^https?:\/\//i.test(text)) return 'url'
  return 'text'
}

export function parseGeoPayload(raw: string): QrGeoContent | null {
  const m = /^geo:\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)(?:.*?[?;]q=[^()]*\(([^)]*)\))?/i.exec(raw.trim())
  if (!m) return null
  const lat = Number(m[1])
  const lng = Number(m[2])
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) return null
  return {
    latitude: m[1],
    longitude: m[2],
    ...(m[3]?.trim() ? { label: m[3].trim() } : {}),
  }
}

export function parseVEventPayload(raw: string): QrVEventContent | null {
  const text = raw.trim()
  if (!/BEGIN:VEVENT/i.test(text)) return null
  const field = (name: string): string | undefined => {
    const m = new RegExp(`^${name}(?:;[^:]*)?:(.*)$`, 'mi').exec(text)
    if (!m) return undefined
    const value = m[1].trim()
    return value ? value : undefined
  }
  const title = field('SUMMARY')
  if (!title) return null
  const dtstart = field('DTSTART')
  const dtend = field('DTEND')
  const location = field('LOCATION')
  const description = field('DESCRIPTION')
  return {
    title: unescapeVCardText(title),
    ...(location ? { location: unescapeVCardText(location) } : {}),
    ...(dtstart ? { start: fromIcsDate(dtstart) } : {}),
    ...(dtend ? { end: fromIcsDate(dtend) } : {}),
    ...(description ? { description: unescapeVCardText(description.replace(/\\n/gi, '\n')) } : {}),
  }
}

export function parseMeCardPayload(raw: string): QrMeCardContent | null {
  const text = raw.trim()
  const m = /^MECARD:(.*)$/is.exec(text)
  if (!m) return null
  const body = m[1].replace(/;;\s*$/, '')
  const fields = splitEscaped(body, ';')
  let name = ''
  let phone: string | undefined
  let email: string | undefined
  let url: string | undefined
  let company: string | undefined
  let address: string | undefined
  for (const field of fields) {
    const idx = field.indexOf(':')
    if (idx <= 0) continue
    const key = field.slice(0, idx).toUpperCase()
    const value = field.slice(idx + 1).replace(/\\([\\;:])/g, '$1').trim()
    if (!value) continue
    if (key === 'N' && !name) name = value
    else if (key === 'TEL' && !phone) phone = value
    else if (key === 'EMAIL' && !email) email = value
    else if (key === 'URL' && !url) url = value
    else if (key === 'ORG' && !company) company = value
    else if (key === 'ADR' && !address) address = value
  }
  if (!name && !phone && !email && !url) return null
  return {
    name,
    ...(phone ? { phone } : {}),
    ...(email ? { email } : {}),
    ...(url ? { url } : {}),
    ...(company ? { company } : {}),
    ...(address ? { address } : {}),
  }
}