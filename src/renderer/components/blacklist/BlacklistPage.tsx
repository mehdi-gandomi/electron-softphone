import { useMemo, useState } from 'react'
import { useBlacklistStore } from '../../stores/blacklistStore'
import { useI18n } from '../../lib/i18n'
import { formatDate } from '../../lib/utils'
import { normalizePhoneNumber } from '../../../shared/phone'
import type { BlacklistSyncState } from '../../../shared/types'

const SYNC_STYLE: Record<BlacklistSyncState, string> = {
  pending: 'bg-warning/15 text-warning',
  synced: 'bg-success/15 text-success',
  failed: 'bg-error/15 text-error',
}

export function BlacklistPage() {
  const { t } = useI18n()
  const { entries, remove, clear, resync, add } = useBlacklistStore()
  const [query, setQuery] = useState('')
  const [showAdd, setShowAdd] = useState(false)
  const [number, setNumber] = useState('')
  const [reason, setReason] = useState('')
  const [statusMsg, setStatusMsg] = useState('')
  const [busy, setBusy] = useState(false)

  const filtered = useMemo(() => {
    const needle = normalizePhoneNumber(query)
    if (!needle) return entries
    return entries.filter((entry) => entry.number.includes(needle) || needle.includes(entry.number))
  }, [entries, query])

  const flash = (message: string) => {
    setStatusMsg(message)
    setTimeout(() => setStatusMsg(''), 2500)
  }

  const handleAdd = async () => {
    const normalized = normalizePhoneNumber(number)
    if (!normalized) {
      flash(t('blacklist.invalidNumber'))
      return
    }
    setBusy(true)
    const error = await add({
      number: normalized,
      rawNumber: number.trim(),
      reason: reason.trim(),
      source: 'manual',
    })
    setBusy(false)
    if (error) {
      flash(error)
      return
    }
    setNumber('')
    setReason('')
    setShowAdd(false)
    flash(t('blacklist.added'))
  }

  const handleRetry = async (id: string) => {
    const error = await resync(id)
    flash(error ? t('blacklist.retryFailed') : t('blacklist.retryOk'))
  }

  return (
    <div className="flex flex-col h-full">
      {/* Header */}
      <div className="flex items-center justify-between gap-2 mb-4">
        <h1 className="text-lg font-semibold text-text">
          {t('blacklist.title')}
          {entries.length > 0 && (
            <span className="ms-2 text-xs font-normal text-text-muted">({entries.length})</span>
          )}
        </h1>
        <div className="flex items-center gap-2 flex-shrink-0">
          <button
            type="button"
            onClick={() => setShowAdd((prev) => !prev)}
            className="text-xs text-accent hover:underline transition-colors"
          >
            {showAdd ? t('blacklist.cancel') : t('blacklist.add')}
          </button>
          {entries.length > 0 && (
            <button
              type="button"
              onClick={() => void clear()}
              className="text-xs text-text-muted hover:text-error transition-colors"
            >
              {t('blacklist.clearAll')}
            </button>
          )}
        </div>
      </div>

      {statusMsg && <p className="text-[11px] text-text-muted mb-2">{statusMsg}</p>}

      {/* Manual add */}
      {showAdd && (
        <div className="mb-4 p-3 rounded-xl border border-border bg-bg-surface space-y-2">
          <div>
            <label className="block text-xs text-text-secondary mb-1.5">{t('blacklist.number')}</label>
            <input
              type="text"
              value={number}
              onChange={(e) => setNumber(e.target.value)}
              className="input-field text-sm font-mono"
              dir="ltr"
              placeholder="09121234567"
              autoFocus
            />
          </div>
          <div>
            <label className="block text-xs text-text-secondary mb-1.5">{t('blacklist.reason')}</label>
            <textarea
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              rows={2}
              maxLength={500}
              className="input-field text-sm resize-none"
              placeholder={t('blacklist.reasonOptional')}
            />
          </div>
          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setShowAdd(false)}
              className="px-3 py-1.5 rounded-lg text-xs text-text-secondary hover:text-text transition-colors"
            >
              {t('blacklist.cancel')}
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => void handleAdd()}
              className="px-3 py-1.5 rounded-lg text-xs font-medium bg-danger text-text-inverse hover:bg-danger-hover disabled:opacity-60 transition-colors"
            >
              {t('blacklist.add')}
            </button>
          </div>
        </div>
      )}

      {/* Search */}
      {entries.length > 0 && (
        <input
          type="text"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          className="input-field text-sm mb-3"
          dir="ltr"
          placeholder={t('blacklist.search')}
        />
      )}

      {/* List */}
      <div className="flex-1 overflow-y-auto space-y-1">
        {filtered.length === 0 ? (
          <div className="flex flex-col items-center justify-center h-40 text-text-muted">
            <svg width="40" height="40" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" className="mb-2 opacity-50">
              <circle cx="12" cy="12" r="10" />
              <line x1="4.93" y1="4.93" x2="19.07" y2="19.07" />
            </svg>
            <p className="text-sm">{t('blacklist.empty')}</p>
          </div>
        ) : (
          filtered.map((entry) => (
            <div
              key={entry.id}
              className="flex items-start gap-3 p-3 rounded-xl border border-border bg-bg-surface"
            >
              <div className="flex-1 min-w-0">
                <div className="flex items-center gap-2">
                  <span className="text-sm font-medium text-text font-mono truncate" dir="ltr">
                    {entry.rawNumber || entry.number}
                  </span>
                  <span className={`px-1.5 py-0.5 rounded-full text-[9px] font-bold flex-shrink-0 ${SYNC_STYLE[entry.syncState]}`}>
                    {t(`blacklist.sync.${entry.syncState}`)}
                  </span>
                  {entry.hitCount > 0 && (
                    <span className="px-1.5 py-0.5 rounded-full bg-accent/15 text-accent text-[9px] font-bold flex-shrink-0">
                      {t('blacklist.hits', { count: entry.hitCount })}
                    </span>
                  )}
                </div>
                {entry.name && entry.name !== entry.rawNumber && (
                  <p className="text-xs text-text-secondary mt-0.5 truncate">{entry.name}</p>
                )}
                {entry.reason ? (
                  <p className="text-xs text-text-secondary mt-1 line-clamp-2">{entry.reason}</p>
                ) : (
                  <p className="text-xs text-text-muted mt-1 italic">{t('blacklist.noReason')}</p>
                )}
                <p className="text-[10px] text-text-muted mt-1">
                  {t('blacklist.operator', {
                    ext: entry.extension || '—',
                    id: entry.operatorId || '—',
                  })}
                </p>
              </div>
              <div className="text-end flex-shrink-0 flex flex-col items-end gap-1">
                <p className="text-xs text-text-muted">{formatDate(entry.createdAt)}</p>
                {entry.syncState === 'failed' && (
                  <button
                    type="button"
                    onClick={() => void handleRetry(entry.id)}
                    className="text-[10px] text-accent hover:underline"
                    title={entry.syncError}
                  >
                    {t('blacklist.retry')}
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => void remove(entry.id)}
                  className="text-[10px] text-text-muted hover:text-error transition-colors"
                >
                  {t('blacklist.remove')}
                </button>
              </div>
            </div>
          ))
        )}
      </div>
    </div>
  )
}
