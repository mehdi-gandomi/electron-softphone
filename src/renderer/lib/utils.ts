export function randomId(): string {
  return Math.random().toString(36).substring(2) + Date.now().toString(36)
}

export function formatDuration(seconds: number): string {
  const h = Math.floor(seconds / 3600)
  const m = Math.floor((seconds % 3600) / 60)
  const s = seconds % 60
  if (h > 0) {
    return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`
  }
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`
}

export function formatTime(ts: number, locale?: string): string {
  return new Date(ts).toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit' })
}

export function formatDate(ts: number, locale: 'fa' | 'en' = 'en'): string {
  const d = new Date(ts)
  const now = new Date()
  if (d.toDateString() === now.toDateString()) {
    return (locale === 'fa' ? 'امروز ' : 'Today ') + formatTime(ts, locale)
  }
  const yesterday = new Date(now)
  yesterday.setDate(yesterday.getDate() - 1)
  if (d.toDateString() === yesterday.toDateString()) {
    return (locale === 'fa' ? 'دیروز ' : 'Yesterday ') + formatTime(ts, locale)
  }
  return d.toLocaleDateString(locale, { year: 'numeric', month: 'short', day: 'numeric' }) + ' ' + formatTime(ts, locale)
}

export function formatNumber(num: string): string {
  // Simple US number formatting
  const cleaned = num.replace(/\D/g, '')
  if (cleaned.length === 10) {
    return `(${cleaned.slice(0, 3)}) ${cleaned.slice(3, 6)}-${cleaned.slice(6)}`
  }
  if (cleaned.length === 11 && cleaned[0] === '1') {
    return `+1 (${cleaned.slice(1, 4)}) ${cleaned.slice(4, 7)}-${cleaned.slice(7)}`
  }
  return num
}
