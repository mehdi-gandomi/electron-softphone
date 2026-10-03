import { create } from 'zustand'
import type { CallRecord } from '../../shared/types'

const LEGACY_STORAGE_KEY = 'voxphone-call-history'

function loadLegacyRecords(): CallRecord[] {
  try {
    const raw = localStorage.getItem(LEGACY_STORAGE_KEY)
    if (!raw) return []
    const parsed = JSON.parse(raw)
    return Array.isArray(parsed) ? parsed : []
  } catch {
    return []
  }
}

function persist(records: CallRecord[]) {
  void window.api?.history?.set(records)
}

interface HistoryStore {
  records: CallRecord[]
  setRecords: (records: CallRecord[]) => void
  addRecord: (record: CallRecord) => void
  removeRecord: (id: string) => void
  clearAll: () => void
  getFiltered: (filter: 'all' | 'missed' | 'dialed' | 'received') => CallRecord[]
}

export const useHistoryStore = create<HistoryStore>((set, get) => ({
  records: loadLegacyRecords(),

  setRecords: (records) => {
    persist(records)
    set({ records })
  },

  addRecord: (record) =>
    set((s) => {
      const records = [record, ...s.records.filter((r) => r.id !== record.id)]
      void window.api?.history?.add(record)
      return { records }
    }),

  removeRecord: (id) =>
    set((s) => {
      const records = s.records.filter((r) => r.id !== id)
      void window.api?.history?.remove(id)
      return { records }
    }),

  clearAll: () => {
    void window.api?.history?.clear()
    set({ records: [] })
  },

  getFiltered: (filter) => {
    const { records } = get()
    switch (filter) {
      case 'missed':
        return records.filter((r) => r.result === 'missed')
      case 'dialed':
        return records.filter((r) => r.direction === 'outbound')
      case 'received':
        return records.filter((r) => r.direction === 'inbound' && r.result === 'answered')
      default:
        return records
    }
  },
}))

export async function hydrateCallHistory(): Promise<void> {
  const local = loadLegacyRecords()
  const merged = await window.api.history.merge(local)
  const live = useHistoryStore.getState().records
  const byId = new Map<string, CallRecord>()
  for (const record of merged) byId.set(record.id, record)
  for (const record of live) {
    if (!byId.has(record.id)) byId.set(record.id, record)
  }
  const records = Array.from(byId.values()).sort((a, b) => b.timestamp - a.timestamp)
  if (records.length !== merged.length) {
    await window.api.history.set(records)
  }
  useHistoryStore.setState({ records })
  try {
    localStorage.removeItem(LEGACY_STORAGE_KEY)
  } catch {
    /* ignore quota / private mode */
  }
}
