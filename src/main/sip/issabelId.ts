import { getHeader, type SipMessage } from './message'

/** Asterisk/Issabel uniqueid looks like unix-epoch.sequence (e.g. 1600000000.12). */
const UNIQUEID_RE = /(\d{9,12}\.\d+)/

const FALLBACK_HEADERS = [
  'x-uniqueid',
  'x-unique-id',
  'x-asterisk-uniqueid',
  'x-asterisk-unique-id',
  'x-linkedid',
  'x-linked-id',
  'x-asterisk-linkedid',
]

export function normalizeIssabelUniqueId(raw?: string): string {
  if (!raw) return ''
  const text = String(raw).trim().replace(/^["']+|["']+$/g, '')
  if (!text || text.toLowerCase() === 'null' || text === '-') return ''
  const match = text.match(UNIQUEID_RE)
  if (match) return match[1]
  if (/^[A-Za-z0-9._-]{3,80}$/.test(text)) return text
  return ''
}

function headerValues(msg: SipMessage, name: string): string[] {
  const key = name.trim().toLowerCase()
  if (!key) return []
  const val = msg.headers[key]
  if (Array.isArray(val)) return val.map(String)
  if (typeof val === 'string') return [val]
  return []
}

/** Read Issabel/Asterisk uniqueid from INVITE or 200 OK. Header names differ by PBX version. */
export function extractIssabelUniqueId(msg: SipMessage, preferredHeader?: string): string {
  const names: string[] = []
  const preferred = preferredHeader?.trim().toLowerCase()
  if (preferred) names.push(preferred)
  for (const name of FALLBACK_HEADERS) {
    if (!names.includes(name)) names.push(name)
  }

  for (const name of names) {
    for (const raw of headerValues(msg, name)) {
      const id = normalizeIssabelUniqueId(raw)
      if (id) return id
    }
  }

  for (const [key, val] of Object.entries(msg.headers)) {
    if (!key.startsWith('x-')) continue
    const first = Array.isArray(val) ? val[0] : val
    const id = normalizeIssabelUniqueId(typeof first === 'string' ? first : '')
    if (id) return id
  }

  const uui = getHeader(msg, 'user-to-user')
  return normalizeIssabelUniqueId(uui)
}

export function listCustomSipHeaders(msg: SipMessage): string {
  const parts: string[] = []
  for (const [key, val] of Object.entries(msg.headers)) {
    if (!key.startsWith('x-') && key !== 'user-to-user') continue
    const text = Array.isArray(val) ? val.join(' | ') : String(val)
    parts.push(`${key}: ${text}`)
  }
  return parts.join('; ')
}
