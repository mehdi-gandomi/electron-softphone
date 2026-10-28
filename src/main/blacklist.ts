import { app } from 'electron'
import fs from 'fs'
import path from 'path'
import type {
  BlacklistAddInput,
  BlacklistEntry,
  BlacklistSource,
  BlacklistSyncState,
} from '../shared/types'
import { normalizePhoneNumber, phoneNumbersMatch } from '../shared/phone'
import { postBlacklistEntry, type RemoteApiResponse } from './remoteApi'
import { currentAppVersion, envelopeOk, operatorIdentity } from './operatorMetrics'
import { addLog } from './sip/transport'

const SOURCES: BlacklistSource[] = ['incoming', 'history', 'manual']
const SYNC_STATES: BlacklistSyncState[] = ['pending', 'synced', 'failed']

let cache: BlacklistEntry[] | null = null
let notify: ((entries: BlacklistEntry[]) => void) | null = null
/** Entries with a logging request in flight — retry must not double-post. */
const pushInFlight = new Set<string>()

function blacklistFilePath(): string {
  return path.join(app.getPath('userData'), 'blacklist.json')
}

function isBlacklistEntry(value: unknown): value is BlacklistEntry {
  if (!value || typeof value !== 'object') return false
  const r = value as BlacklistEntry
  return (
    typeof r.id === 'string' &&
    typeof r.number === 'string' &&
    typeof r.createdAt === 'number' &&
    SOURCES.includes(r.source) &&
    SYNC_STATES.includes(r.syncState)
  )
}

function readAll(): BlacklistEntry[] {
  try {
    const raw = fs.readFileSync(blacklistFilePath(), 'utf8')
    const parsed = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    return parsed.filter(isBlacklistEntry)
  } catch {
    return []
  }
}

function writeAll(entries: BlacklistEntry[]): void {
  const file = blacklistFilePath()
  const dir = path.dirname(file)
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true })
  }
  const tmp = `${file}.tmp`
  fs.writeFileSync(tmp, JSON.stringify(entries), 'utf8')
  try {
    fs.renameSync(tmp, file)
  } catch {
    fs.copyFileSync(tmp, file)
    try {
      fs.unlinkSync(tmp)
    } catch {
      /* ignore */
    }
  }
}

function load(): BlacklistEntry[] {
  if (!cache) cache = readAll()
  return cache
}

function persist(entries: BlacklistEntry[]): BlacklistEntry[] {
  cache = entries
  writeAll(entries)
  notify?.(cache)
  return cache
}

function sortByTime(entries: BlacklistEntry[]): BlacklistEntry[] {
  return entries.sort((a, b) => b.createdAt - a.createdAt)
}

function findEntry(number: string): BlacklistEntry | undefined {
  return load().find((entry) => phoneNumbersMatch(entry.number, number))
}

/** Push mutations to the renderer (Blacklist page stays live across windows). */
export function attachBlacklistNotify(callback: (entries: BlacklistEntry[]) => void): void {
  notify = callback
}

export function getBlacklist(): BlacklistEntry[] {
  return load()
}

export function blacklistExists(number: string | null | undefined): boolean {
  const normalized = normalizePhoneNumber(number)
  if (!normalized) return false
  return Boolean(findEntry(normalized))
}

/** Synchronous check used by the SIP engine on inbound INVITE. */
export function isNumberBlacklisted(number: string | null | undefined): boolean {
  return blacklistExists(number)
}

/** Counts an auto-declined inbound attempt without touching the API. */
export function recordBlacklistHit(number: string, callId: string): boolean {
  const entry = findEntry(number)
  if (!entry) return false
  addLog('info', `[blacklist] blocked inbound call=${String(callId || '')} caller=${entry.number}`)
  const next = load().map((item) =>
    item.id === entry.id
      ? { ...item, hitCount: item.hitCount + 1, lastHitAt: Date.now() }
      : item
  )
  persist(next)
  return true
}

function buildEntry(input: BlacklistAddInput, existing?: BlacklistEntry): BlacklistEntry {
  const number = normalizePhoneNumber(input.number)
  const rawNumber = String(input.rawNumber || input.number || '').trim() || number
  const name = String(input.name || '').trim()
  const reason = String(input.reason || '').trim().slice(0, 500)
  const who = operatorIdentity()
  const now = Date.now()
  const source: BlacklistSource = SOURCES.includes(input.source as BlacklistSource)
    ? (input.source as BlacklistSource)
    : 'manual'

  return {
    id: existing?.id || `bl-${now}`,
    number,
    rawNumber,
    name: name || existing?.name || '',
    reason: reason || existing?.reason || '',
    operatorId: who?.nationalCode || existing?.operatorId || '',
    extension: who?.extension || existing?.extension || '',
    callId: String(input.callId || '').trim() || existing?.callId || '',
    issabelId: String(input.issabelId || '').trim() || existing?.issabelId || '',
    source,
    // Re-blocking refreshes the event: the API logs one row per block action.
    createdAt: now,
    createdAtIso: new Date(now).toISOString(),
    hitCount: existing?.hitCount ?? 0,
    lastHitAt: existing?.lastHitAt ?? 0,
    // A re-block of an already-synced number is logged again as a new event.
    syncState: 'pending',
    syncError: '',
  }
}

export function addBlacklistEntry(input: BlacklistAddInput): BlacklistEntry | null {
  const number = normalizePhoneNumber(input.number)
  if (!number) {
    addLog('error', '[blacklist] add skipped: empty caller id')
    return null
  }

  const existing = findEntry(number)
  const entry = buildEntry({ ...input, number }, existing)

  if (existing) {
    persist(load().map((item) => (item.id === existing.id ? entry : item)))
  } else {
    persist([entry, ...load()])
  }
  addLog(
    'info',
    `[blacklist] added caller=${number} reason=${entry.reason || '(none)'} operator=${entry.operatorId || '(none)'} ext=${entry.extension || '(none)'}`
  )
  void pushBlacklistEntry(entry.id)
  return entry
}

export function removeBlacklistEntry(id: string): BlacklistEntry[] {
  const removed = load().filter((entry) => entry.id !== String(id || ''))
  persist(removed)
  return removed
}

export function clearBlacklist(): BlacklistEntry[] {
  persist([])
  return cache || []
}

function setSyncState(id: string, state: BlacklistSyncState, error = ''): void {
  const next = load().map((entry) =>
    entry.id === id ? { ...entry, syncState: state, syncError: error } : entry
  )
  persist(next)
}

/**
 * Prefer the server's own wording for a rejected row: validation failures come back
 * as HTTP 200 + `status: "error"`, where a bare status code would read like success.
 */
function responseError(response: RemoteApiResponse): string {
  if (response.error) return response.error
  const json = response.json
  if (json && typeof json === 'object') {
    const record = json as Record<string, unknown>
    for (const key of ['message', 'msg', 'error', 'detail', 'errors']) {
      const value = record[key]
      if (typeof value === 'string' && value.trim()) return value.trim().slice(0, 200)
      if (value && typeof value === 'object') return JSON.stringify(value).slice(0, 200)
    }
  }
  return `HTTP ${response.status}`
}

/**
 * Fire-and-forget logging of one block (operator id, date/time, caller id, reason).
 * Network/API failures only mark the entry — they never affect the call or the UI.
 */
export async function pushBlacklistEntry(id: string): Promise<BlacklistEntry | null> {
  const entry = load().find((item) => item.id === id)
  if (!entry) return null
  if (pushInFlight.has(id)) return entry

  pushInFlight.add(id)
  try {
    const response = await postBlacklistEntry({
      nationalCode: entry.operatorId,
      extension: entry.extension,
      callerId: entry.number,
      callerName: entry.name,
      reason: entry.reason,
      issabelId: entry.issabelId,
      calledNumber: entry.extension,
      blacklistedAt: entry.createdAtIso,
      appVersion: currentAppVersion(),
    })
    if (response.ok && envelopeOk(response.json)) {
      setSyncState(id, 'synced')
      addLog('info', `[blacklist] logged caller=${entry.number}`)
    } else {
      const message = responseError(response)
      setSyncState(id, 'failed', message)
      addLog('error', `[blacklist] logging failed caller=${entry.number}: ${message}`)
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    setSyncState(id, 'failed', message)
    addLog('error', `[blacklist] logging crashed caller=${entry.number}: ${message}`)
  } finally {
    pushInFlight.delete(id)
  }
  return load().find((item) => item.id === id) || null
}

export async function resyncBlacklistEntry(id: string): Promise<BlacklistEntry | null> {
  const entry = load().find((item) => item.id === String(id || ''))
  if (!entry) return null
  setSyncState(id, 'pending')
  return pushBlacklistEntry(id)
}
