/** Caller user from From / PAI / RPID. Issabel often omits angle brackets. */
export function sipUserFromUriHeader(header: string): string {
  const raw = header.trim()
  if (!raw) return ''
  const angled = raw.match(/<(?:sip|sips):([^@>;]+)@/i)
  if (angled?.[1]) return decodeURIComponent(angled[1])
  const bare = raw.match(/(?:sip|sips):([^@>;\s]+)@/i)
  if (bare?.[1]) return decodeURIComponent(bare[1])
  const tel = raw.match(/<tel:([^>;]+)>/i) || raw.match(/(?:^|[^\w])tel:([^>;\s]+)/i)
  if (tel?.[1]) return tel[1].replace(/\s+/g, '')
  const angledUser = raw.match(/<(?:sip|sips):([^@>;]+)>/i)
  if (angledUser?.[1]) return decodeURIComponent(angledUser[1])
  return ''
}

export function resolveCallerNumber(input: {
  pai?: string
  rpid?: string
  ppi?: string
  from?: string
  diversion?: string
  extra?: string[]
}): string {
  const identityHeaders = [input.pai, input.rpid, input.ppi, input.from, ...(input.extra || [])]
  let extension = ''

  for (const header of identityHeaders) {
    const phones = phonesInHeader(header || '')
    const subscriber = phones.find(isSubscriberNumber)
    if (subscriber) return subscriber
    if (!extension) {
      extension = phones.find(isExtensionNumber) || ''
    }
  }

  if (extension) return extension

  return phonesInHeader(input.diversion || '').find(isSubscriberNumber) || ''
}

function phonesInHeader(header: string): string[] {
  const found: string[] = []
  pushPhones(found, sipUserFromUriHeader(header))
  for (const match of header.matchAll(/"([^"]*)"/g)) {
    pushPhones(found, match[1] || '')
  }
  return found
}

function pushPhones(found: string[], text: string): void {
  for (const phone of phoneTokens(text)) {
    if (!found.includes(phone)) found.push(phone)
  }
}

function phoneTokens(text: string): string[] {
  const raw = text.trim()
  if (!raw || isIgnoredCallerLabel(raw)) return []

  const withoutAddresses = raw.replace(/\d{1,3}(?:\.\d{1,3}){3}/g, ' ')
  const matches = withoutAddresses.match(/\+?\d(?:[\s()-]*\d){1,14}/g) || []
  const tokens: string[] = []

  for (const match of matches) {
    const compact = match.replace(/[\s()-]/g, '')
    if (/^\+?\d{2,15}$/.test(compact) && !tokens.includes(compact)) tokens.push(compact)
  }

  return tokens
}

function isIgnoredCallerLabel(value: string): boolean {
  const lower = value.trim().toLowerCase()
  return lower === 'anonymous' || lower === 'unknown' || lower === 'restricted' || lower === 'unavailable'
}

/** Mobile, landline, or international number. Short trunk prefixes such as 021 are not enough. */
function isSubscriberNumber(value: string): boolean {
  if (value.startsWith('+') || value.startsWith('0')) return value.length >= 8
  return value.length >= 7 && value.length <= 15
}

/** Internal extension such as 203. A leading 0 is a trunk prefix, not an extension. */
function isExtensionNumber(value: string): boolean {
  return /^[1-9]\d{1,5}$/.test(value)
}
