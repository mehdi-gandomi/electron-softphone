import { create } from 'zustand'
import type { BlacklistAddInput, BlacklistEntry } from '../../shared/types'
import { normalizePhoneNumber, phoneNumbersMatch } from '../../shared/phone'

interface BlacklistResult {
  success: boolean
  entry?: BlacklistEntry
  entries?: BlacklistEntry[]
  error?: string
}

interface BlacklistStore {
  entries: BlacklistEntry[]
  loaded: boolean
  setEntries: (entries: BlacklistEntry[]) => void
  hydrate: () => Promise<void>
  /** Returns null on success, or the error message when the block was rejected */
  add: (input: BlacklistAddInput) => Promise<string | null>
  remove: (id: string) => Promise<void>
  clear: () => Promise<void>
  resync: (id: string) => Promise<string | null>
  has: (number: string | null | undefined) => boolean
}

export const useBlacklistStore = create<BlacklistStore>((set, get) => ({
  entries: [],
  loaded: false,

  setEntries: (entries) => set({ entries, loaded: true }),

  hydrate: async () => {
    try {
      const entries = await window.api.blacklist.list()
      set({ entries, loaded: true })
    } catch {
      set({ loaded: true })
    }
  },

  add: async (input) => {
    const result = (await window.api.blacklist.add(input)) as BlacklistResult
    if (!result.success) return result.error || 'blacklist-add-failed'
    if (result.entry) {
      set((s) => ({
        entries: [
          result.entry as BlacklistEntry,
          ...s.entries.filter((item) => item.id !== result.entry?.id),
        ],
      }))
    }
    return null
  },

  remove: async (id) => {
    const result = (await window.api.blacklist.remove(id)) as BlacklistResult
    if (result.entries) set({ entries: result.entries })
    else set((s) => ({ entries: s.entries.filter((item) => item.id !== id) }))
  },

  clear: async () => {
    const result = (await window.api.blacklist.clear()) as BlacklistResult
    set({ entries: result.entries || [] })
  },

  resync: async (id) => {
    set((s) => ({
      entries: s.entries.map((item) =>
        item.id === id ? { ...item, syncState: 'pending' as const, syncError: '' } : item
      ),
    }))
    const result = (await window.api.blacklist.resync(id)) as BlacklistResult
    if (result.entry) {
      set((s) => ({
        entries: s.entries.map((item) => (item.id === result.entry?.id ? result.entry! : item)),
      }))
      return result.entry.syncState === 'synced' ? null : result.entry.syncError || 'failed'
    }
    return result.error || 'failed'
  },

  has: (number) => {
    const normalized = normalizePhoneNumber(number)
    if (!normalized) return false
    return get().entries.some((entry) => phoneNumbersMatch(entry.number, normalized))
  },
}))

/** Boot-time load, mirroring `hydrateCallHistory()`. */
export function hydrateBlacklist(): Promise<void> {
  return useBlacklistStore.getState().hydrate()
}

/** Live updates from the main process (auto-block hits, retries from other views). */
export function subscribeBlacklistChanges(): () => void {
  const onChanged = (...args: unknown[]) => {
    const entries = args[0] as BlacklistEntry[]
    if (Array.isArray(entries)) useBlacklistStore.getState().setEntries(entries)
  }
  window.api.on('blacklist:changed', onChanged)
  return () => window.api.off('blacklist:changed', onChanged)
}
