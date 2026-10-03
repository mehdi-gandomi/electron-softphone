import { app } from 'electron'
import fs from 'fs'
import path from 'path'
import type { CallRecord } from '../shared/types'

let cache: CallRecord[] | null = null

function historyFilePath(): string {
  return path.join(app.getPath('userData'), 'call-history.json')
}

function isCallRecord(value: unknown): value is CallRecord {
  if (!value || typeof value !== 'object') return false
  const r = value as CallRecord
  return typeof r.id === 'string' && typeof r.number === 'string' && typeof r.timestamp === 'number'
}

function readAll(): CallRecord[] {
  try {
    const raw = fs.readFileSync(historyFilePath(), 'utf8')
    const parsed = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    return parsed.filter(isCallRecord)
  } catch {
    return []
  }
}

function writeAll(records: CallRecord[]): void {
  const file = historyFilePath()
  const dir = path.dirname(file)
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true })
  }
  const tmp = `${file}.tmp`
  fs.writeFileSync(tmp, JSON.stringify(records), 'utf8')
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

function load(): CallRecord[] {
  if (!cache) cache = readAll()
  return cache
}

function persist(records: CallRecord[]): CallRecord[] {
  cache = records
  writeAll(records)
  return cache
}

function sortByTime(records: CallRecord[]): CallRecord[] {
  return records.sort((a, b) => b.timestamp - a.timestamp)
}

export function getCallHistory(): CallRecord[] {
  return load()
}

export function setCallHistory(records: unknown): CallRecord[] {
  const next = (Array.isArray(records) ? records : []).filter(isCallRecord)
  return persist(sortByTime(next))
}

export function addCallHistoryRecord(record: unknown): CallRecord[] {
  if (!isCallRecord(record)) return load()
  const rest = load().filter((r) => r.id !== record.id)
  return persist([record, ...rest])
}

export function removeCallHistoryRecord(id: string): CallRecord[] {
  return persist(load().filter((r) => r.id !== String(id || '')))
}

export function clearCallHistory(): CallRecord[] {
  return persist([])
}

export function mergeCallHistory(incoming: unknown): CallRecord[] {
  const extra = (Array.isArray(incoming) ? incoming : []).filter(isCallRecord)
  const byId = new Map<string, CallRecord>()
  for (const record of load()) byId.set(record.id, record)
  for (const record of extra) {
    if (!byId.has(record.id)) byId.set(record.id, record)
  }
  return persist(sortByTime(Array.from(byId.values())))
}
