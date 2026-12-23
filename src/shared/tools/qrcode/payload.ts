import type {
  QrContentType,
  QrEmailContent,
  QrPhoneContent,
  QrVCardContent,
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
        url ? `URL:${url}` : '',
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
    default:
      return state.textContent.trim()
  }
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
      vcard.url = value.trim()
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
  const sms = /^(?:smsto|sms):([^:]+)(?::(.*))?$/i.exec(trimmed)
  if (sms) {
    return { phone: sms[1].trim(), message: sms[2] ?? '' }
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
  }
}

/** Guesses the content type of pasted or scanned text so the workbench can switch to the right form. */
export function detectQrContentType(raw: string): QrContentType {
  const text = raw.trim()
  if (/^WIFI:/i.test(text) && parseWifiPayload(text)) return 'wifi'
  if (/^BEGIN:VCARD/i.test(text) && parseVCardPayload(text)) return 'vcard'
  if (/^mailto:/i.test(text) && parseMailtoPayload(text)) return 'email'
  if (/^(?:smsto|sms|tel):/i.test(text) && parsePhonePayload(text)) return 'phone'
  if (/^https?:\/\//i.test(text)) return 'url'
  return 'text'
}