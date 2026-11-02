import { app } from 'electron'
import { normalizeNationalCode } from '../shared/nationalCode'
import type { HangupBy } from '../shared/types'
import {
  getCallStats,
  postCallEvent,
  postCallStatsAppVersion,
  postDndEvent,
} from './remoteApi'
import { getSettings } from './store'
import { addLog } from './sip/transport'

export function currentAppVersion(): string {
  try {
    return app.getVersion()
  } catch {
    return ''
  }
}

/** Logged-in operator identity, or null when the national code is missing/invalid. */
export function operatorIdentity(): { nationalCode: string; extension?: string } | null {
  const access = getSettings().userAccess
  const nationalCode = normalizeNationalCode(access?.profile?.nationalCode || '')
  if (!/^\d{10}$/.test(nationalCode)) return null
  const extension = String(access?.reservedExtension?.extension || '').trim()
  return {
    nationalCode,
    extension: extension || undefined,
  }
}

export async function reportCallEvent(
  event: 'incoming' | 'answered' | 'unanswered' | 'rejected' | 'outgoing',
  call: {
    callId?: string
    issabelId?: string
    mobile?: string
    durationSeconds?: number
    direction?: string
    hangupBy?: HangupBy
  }
): Promise<void> {
  const who = operatorIdentity()
  const callId = String(call.callId || '').trim()
  if (!who || !callId) return
  try {
    await postCallEvent({
      nationalCode: who.nationalCode,
      extension: who.extension,
      event,
      callId,
      issabelId: call.issabelId,
      // گزارش کامل: شماره هرگز خالی نرود تا ردیف پنل «مجهول/ناقص» نشود
      mobile: call.mobile || 'Unknown',
      durationSeconds: call.durationSeconds,
      hangupBy: call.hangupBy,
    })
  } catch {
    // Call metrics must not affect the live call.
  }
}

export async function reportEndedCall(data: {
  callId?: string
  direction?: string
  result?: string
  silent?: boolean
  issabelId?: string
  remoteNumber?: string
  duration?: number
  hangupBy?: HangupBy
}): Promise<void> {
  const call = {
    callId: data.callId,
    issabelId: data.issabelId,
    mobile: data.remoteNumber,
    direction: data.direction,
    hangupBy: data.hangupBy,
    durationSeconds: Number.isFinite(data.duration) ? Math.max(0, Number(data.duration)) : undefined,
  }

  // تماس‌های خروجی هم کامل گزارش شوند (رویداد اختصاصی outgoing).
  if (data.direction === 'outbound') {
    if (data.result === 'answered') {
      await reportCallEvent('outgoing', call)
    } else if (data.result === 'busy' || data.result === 'rejected') {
      await reportCallEvent('rejected', call)
    } else {
      await reportCallEvent('unanswered', call)
    }
    return
  }

  if (data.silent && data.result === 'rejected') {
    await reportCallEvent('incoming', { ...call, durationSeconds: undefined })
    await reportCallEvent('rejected', call)
    return
  }
  if (data.result === 'missed') {
    await reportCallEvent('unanswered', call)
    return
  }
  if (data.result === 'rejected') {
    await reportCallEvent('rejected', call)
    return
  }
  if (data.result === 'answered') {
    await reportCallEvent('answered', call)
  }
}

function tehranDateYmd(): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Tehran',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date())
}

/** Shared API envelope check: `status: "error"` means the row was not stored. */
export function envelopeOk(json: unknown): boolean {
  if (!json || typeof json !== 'object') return true
  const status = String((json as { status?: unknown }).status || '')
  return status !== 'error'
}

function versionField(record: Record<string, unknown>): string | null {
  const value = record.app_version ?? record.appVersion ?? record.softphone_version
  if (typeof value === 'string') return value.trim()
  if (typeof value === 'number' && Number.isFinite(value)) return String(value)
  if (value == null) return ''
  return null
}

function readSavedAppVersion(json: unknown): string | null {
  if (!json || typeof json !== 'object') return null
  const root = json as Record<string, unknown>
  const data = root.data !== undefined ? root.data : root
  const rows = Array.isArray(data) ? data : data && typeof data === 'object' ? [data] : []
  for (const row of rows) {
    if (!row || typeof row !== 'object') continue
    const parsed = versionField(row as Record<string, unknown>)
    if (parsed !== null) return parsed
  }
  return null
}

function versionsEqual(a: string, b: string): boolean {
  return a.trim().replace(/^v/i, '') === b.trim().replace(/^v/i, '')
}

let versionSyncInFlight: Promise<void> | null = null
let lastSyncedKey = ''

/** Compare today's operator call-stats app_version with this build; update if different. */
export function syncOperatorAppVersion(): Promise<void> {
  if (versionSyncInFlight) return versionSyncInFlight
  versionSyncInFlight = (async () => {
    const who = operatorIdentity()
    const version = currentAppVersion()
    if (!who || !version) return
    const date = tehranDateYmd()
    const key = `${who.nationalCode}:${version}:${date}`
    if (lastSyncedKey === key) return

    const stats = await getCallStats({
      nationalCode: who.nationalCode,
      date,
    })
    if (!stats.ok || !envelopeOk(stats.json)) {
      addLog('error', `Call-stats GET failed (${stats.status}); skip app_version sync`)
      return
    }

    const saved = readSavedAppVersion(stats.json)
    if (saved !== null && versionsEqual(saved, version)) {
      lastSyncedKey = key
      addLog('info', `Operator call-stats app_version already ${version}`)
      return
    }

    const updated = await postCallStatsAppVersion({
      nationalCode: who.nationalCode,
      appVersion: version,
      extension: who.extension,
      date,
    })
    if (updated.ok && envelopeOk(updated.json)) {
      lastSyncedKey = key
      addLog('info', `Updated operator_daily_call_stats.softphone_version ${saved || '(null)'} → ${version}`)
    } else {
      addLog('error', `Failed to update call-stats app_version (${updated.status})`)
    }
  })().finally(() => {
    versionSyncInFlight = null
  })
  return versionSyncInFlight
}

export async function reportDnd(action: 'start' | 'end'): Promise<void> {
  const who = operatorIdentity()
  if (!who) return
  try {
    await postDndEvent({
      nationalCode: who.nationalCode,
      extension: who.extension,
      action,
    })
  } catch {
    // DND logging must not block the toggle.
  }
}
