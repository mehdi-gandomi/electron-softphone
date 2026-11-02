import { net } from 'electron'
import { normalizeNationalCode } from '../shared/nationalCode'
import type { HangupBy } from '../shared/types'
import { addLog } from './sip/transport'

export type RemoteApiResponse = {
  ok: boolean
  status: number
  json: unknown | null
  error?: string
}

function redactSecrets(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(redactSecrets)
  if (!value || typeof value !== 'object') return value
  const out: Record<string, unknown> = {}
  for (const [key, next] of Object.entries(value as Record<string, unknown>)) {
    out[key] = /pass/i.test(key) ? (next ? '***' : next) : redactSecrets(next)
  }
  return out
}

function logRemoteError(message: string, detail?: unknown) {
  const raw =
    detail === undefined
      ? undefined
      : typeof detail === 'string'
        ? detail
        : JSON.stringify(redactSecrets(detail))
  addLog('error', message, raw)
}

function getApiBaseUrl(): string {
  const fromVite =
    typeof import.meta !== 'undefined'
      ? (import.meta.env?.VITE_AUTH_API_BASE_URL as string | undefined)
      : undefined
  const fromProcess = process.env.VITE_AUTH_API_BASE_URL
  return String(fromVite || fromProcess || '').replace(/\/+$/, '')
}

async function remoteJsonRequest(
  method: 'GET' | 'POST',
  path: string,
  options?: {
    body?: Record<string, unknown>
    query?: Record<string, string | number | undefined>
    extraHeaders?: Record<string, string>
    cache?: RequestCache
  }
): Promise<RemoteApiResponse> {
  const baseUrl = getApiBaseUrl()
  if (!baseUrl) {
    logRemoteError('Remote API base URL is not set', { method, path })
    return { ok: false, status: 0, json: null, error: 'آدرس API تنظیم نشده است' }
  }

  const url = new URL(`${baseUrl}${path.startsWith('/') ? path : `/${path}`}`)
  if (options?.query) {
    for (const [key, value] of Object.entries(options.query)) {
      if (value === undefined || value === null || value === '') continue
      url.searchParams.set(key, String(value))
    }
  }

  try {
    // Electron's net.fetch uses the Chromium network stack, so it honours the
    // manual proxy applied via session.setProxy (Node's global fetch would not).
    const response = await net.fetch(url.toString(), {
      method,
      cache: options?.cache,
      headers: {
        Accept: 'application/json',
        ...(method === 'POST' ? { 'Content-Type': 'application/json' } : {}),
        ...options?.extraHeaders,
      },
      body: method === 'POST' ? JSON.stringify(options?.body || {}) : undefined,
    })

    let json: unknown | null = null
    try {
      json = await response.json()
    } catch {
      json = null
    }

    const apiStatus =
      json && typeof json === 'object' && 'status' in json
        ? String((json as { status?: unknown }).status || '')
        : ''
    if (!response.ok || apiStatus === 'error') {
      logRemoteError(
        `${method} ${url.toString()} -> ${response.status}${apiStatus ? ` status=${apiStatus}` : ''}`,
        json
      )
    }

    return {
      ok: response.ok,
      status: response.status,
      json,
    }
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err)
    logRemoteError(`${method} ${url.toString()} failed: ${message}`)
    return {
      ok: false,
      status: 0,
      json: null,
      error: 'ارتباط با سرور برقرار نشد',
    }
  }
}

export function remoteJsonPost(
  path: string,
  body: Record<string, unknown>,
  extraHeaders?: Record<string, string>
): Promise<RemoteApiResponse> {
  return remoteJsonRequest('POST', path, { body, extraHeaders })
}

export function remoteJsonGet(
  path: string,
  query?: Record<string, string | number | undefined>,
  extraHeaders?: Record<string, string>
): Promise<RemoteApiResponse> {
  return remoteJsonRequest('GET', path, { query, extraHeaders })
}

/** Public clock probe — no auth, no CSRF. */
export function getEmdadServerTime(): Promise<RemoteApiResponse> {
  return remoteJsonRequest('GET', '/ecrc/api/emdad-phone/server-time', {
    cache: 'no-store',
    extraHeaders: {
      'Cache-Control': 'no-store',
      Pragma: 'no-cache',
    },
  })
}

export function postShiftInfo(nationalCode: string): Promise<RemoteApiResponse> {
  return remoteJsonPost('/ecrc/api/emdad-phone/shift-info', {
    national_code: normalizeNationalCode(nationalCode),
  })
}

export function postAuthLogin(
  username: string,
  password: string,
  appVersion?: string
): Promise<RemoteApiResponse> {
  return remoteJsonPost('/ecrc/api/emdad-phone/login', withAppVersion({
    username: normalizeNationalCode(username),
    password,
  }, appVersion))
}

export function getExtensionsStatus(provinceId: number): Promise<RemoteApiResponse> {
  return remoteJsonGet('/ecrc/api/emdad-phone/extensions/status', {
    province_id: provinceId,
  })
}

export function postReserveExtension(input: {
  provinceId: number
  nationalCode: string
  extension: string
  appVersion?: string
}): Promise<RemoteApiResponse> {
  return remoteJsonPost(
    '/ecrc/api/emdad-phone/extensions/reserve',
    withAppVersion(
      {
        province_id: input.provinceId,
        national_code: normalizeNationalCode(input.nationalCode),
        extension: String(input.extension).trim(),
      },
      input.appVersion
    )
  )
}

export function postLogoutExtension(input: {
  nationalCode: string
  extension: string
  provinceId?: number
}): Promise<RemoteApiResponse> {
  const body: Record<string, unknown> = {
    national_code: normalizeNationalCode(input.nationalCode),
    extension: String(input.extension).trim(),
  }
  if (typeof input.provinceId === 'number' && input.provinceId > 0) {
    body.province_id = input.provinceId
  }
  return remoteJsonPost('/ecrc/api/emdad-phone/logout-extension', body)
}

export function getCallStats(input: {
  nationalCode: string
  date?: string
}): Promise<RemoteApiResponse> {
  return remoteJsonGet('/ecrc/api/emdad-phone/call-stats', {
    national_code: normalizeNationalCode(input.nationalCode),
    date: input.date,
  })
}

export function postCallStatsAppVersion(input: {
  nationalCode: string
  appVersion: string
  extension?: string
  date?: string
}): Promise<RemoteApiResponse> {
  const body: Record<string, unknown> = {
    national_code: normalizeNationalCode(input.nationalCode),
    app_version: String(input.appVersion || '').trim(),
  }
  if (input.extension) body.extension = String(input.extension).trim()
  if (input.date) body.date = input.date
  return remoteJsonPost('/ecrc/api/emdad-phone/call-stats/app-version', body)
}

export function postCallEvent(input: {
  nationalCode: string
  extension?: string
  event: 'incoming' | 'answered' | 'unanswered' | 'rejected' | 'outgoing'
  callId: string
  issabelId?: string
  mobile?: string
  durationSeconds?: number
  hangupBy?: HangupBy
}): Promise<RemoteApiResponse> {
  const body: Record<string, unknown> = {
    national_code: normalizeNationalCode(input.nationalCode),
    event: input.event,
    call_id: input.callId,
  }
  if (input.extension) body.extension = input.extension
  const issabelId = String(input.issabelId || '').trim()
  if (issabelId && issabelId.toLowerCase() !== 'null') body.issabel_id = issabelId
  const mobile = String(input.mobile || '').trim()
  if (mobile) body.mobile = mobile.slice(0, 32)
  if (typeof input.durationSeconds === 'number' && Number.isFinite(input.durationSeconds)) {
    body.duration_seconds = Math.max(0, Math.round(input.durationSeconds))
  }
  // Omit entirely when unknown — the backend treats a missing key as "no report".
  const hangupBy = String(input.hangupBy || '').trim()
  if (hangupBy && hangupBy !== 'unknown') body.hangup_by = hangupBy
  return remoteJsonPost('/ecrc/api/emdad-phone/call-events', body)
}

export function postDndEvent(input: {
  nationalCode: string
  extension?: string
  action: 'start' | 'end'
}): Promise<RemoteApiResponse> {
  const body: Record<string, unknown> = {
    national_code: normalizeNationalCode(input.nationalCode),
    action: input.action,
  }
  if (input.extension) body.extension = input.extension
  return remoteJsonPost('/ecrc/api/emdad-phone/dnd', body)
}

/**
 * Log a caller-ID block to the backend (operator id + date/time + caller id + reason).
 * Endpoint is append-only; the softphone keeps its own local blacklist as the
 * source of truth for auto-reject, so a failure here must never block the UI.
 */
export function postBlacklistEntry(input: {
  nationalCode: string
  extension?: string
  callerId: string
  callerName?: string
  reason?: string
  issabelId?: string
  calledNumber?: string
  blacklistedAt: string
  appVersion?: string
}): Promise<RemoteApiResponse> {
  const body: Record<string, unknown> = {
    national_code: normalizeNationalCode(input.nationalCode),
    // Digits only, no prefix rewriting: the server validates /^\d{4,32}$/ on caller_id
    // and short internal extensions must keep the exact digits the block was made from.
    caller_id: String(input.callerId || '').replace(/\D+/g, '').slice(0, 32),
    blacklisted_at: input.blacklistedAt,
  }
  const extension = String(input.extension || '').trim()
  if (extension) body.extension = extension
  const callerName = String(input.callerName || '').trim()
  if (callerName) body.caller_name = callerName.slice(0, 120)
  const reason = String(input.reason || '').trim()
  if (reason) body.reason = reason.slice(0, 500)
  const issabelId = String(input.issabelId || '').trim()
  if (issabelId && issabelId.toLowerCase() !== 'null') body.issabel_id = issabelId
  const calledNumber = String(input.calledNumber || '').trim()
  if (calledNumber) body.called_number = calledNumber.slice(0, 32)
  return remoteJsonPost(
    '/ecrc/api/emdad-phone/blacklist',
    withAppVersion(body, input.appVersion)
  )
}

/**
 * Release a caller id: stamps `unblocked_by` / `unblocked_at` on the existing
 * blacklist row, matched by (blocked_by, caller_id, blacklisted_at). No new table.
 * Append-only logging stays authoritative locally, so failures only mark the row.
 */
export function postBlacklistUnblock(input: {
  /** Operator releasing the number (also sent as national_code, the request actor) */
  unblockedBy: string
  /** Operator who created the block row — part of the lookup key */
  blockedBy: string
  callerId: string
  blacklistedAt: string
  unblockedAt: string
  extension?: string
  callerName?: string
  reason?: string
  issabelId?: string
  blockedCalls?: number
  appVersion?: string
}): Promise<RemoteApiResponse> {
  const nationalCode = normalizeNationalCode(input.unblockedBy)
  const body: Record<string, unknown> = {
    national_code: nationalCode,
    unblocked_by: nationalCode,
    blocked_by: normalizeNationalCode(input.blockedBy),
    caller_id: String(input.callerId || '').replace(/\D+/g, '').slice(0, 32),
    blacklisted_at: input.blacklistedAt,
    unblocked_at: input.unblockedAt,
  }
  const extension = String(input.extension || '').trim()
  if (extension) body.extension = extension
  const callerName = String(input.callerName || '').trim()
  if (callerName) body.caller_name = callerName.slice(0, 120)
  const reason = String(input.reason || '').trim()
  if (reason) body.reason = reason.slice(0, 500)
  const issabelId = String(input.issabelId || '').trim()
  if (issabelId && issabelId.toLowerCase() !== 'null') body.issabel_id = issabelId
  if (typeof input.blockedCalls === 'number' && Number.isFinite(input.blockedCalls)) {
    body.blocked_calls = Math.max(0, Math.round(input.blockedCalls))
  }
  return remoteJsonPost(
    '/ecrc/api/emdad-phone/blacklist/unblock',
    withAppVersion(body, input.appVersion)
  )
}

function withAppVersion(
  body: Record<string, unknown>,
  appVersion?: string
): Record<string, unknown> {
  const version = String(appVersion || '').trim()
  if (version) body.app_version = version
  return body
}
