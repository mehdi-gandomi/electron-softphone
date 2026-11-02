import { useEffect, useRef, useState, type MouseEvent } from 'react'
import { useHistoryStore } from '../../stores/historyStore'
import { useI18n } from '../../lib/i18n'
import { formatDate, formatDuration } from '../../lib/utils'

type Filter = 'all' | 'missed' | 'dialed' | 'received'

export function CallHistory() {
  const { t } = useI18n()
  const { records, getFiltered, clearAll } = useHistoryStore()
  const [filter, setFilter] = useState<Filter>('all')
  const [playingId, setPlayingId] = useState<string | null>(null)
  const [statusMsg, setStatusMsg] = useState('')
  const [developerUnlocked, setDeveloperUnlocked] = useState(false)
  const audioRef = useRef<HTMLAudioElement | null>(null)
  const filtered = getFiltered(filter)

  useEffect(() => {
    window.api.settings.isDeveloperUnlocked().then(setDeveloperUnlocked).catch(() => {})
  }, [])

  const stopPlayback = () => {
    if (audioRef.current) {
      audioRef.current.pause()
      audioRef.current = null
    }
    setPlayingId(null)
  }

  const handleCall = (number: string) => {
    // تماس‌های ناشناس (بدون شماره) قابل بازنگویی نیستند
    if (!number.trim()) return
    window.api.sip.makeCall(number)
  }

  const handlePlayRecording = async (recordId: string, recordingPath: string, e: MouseEvent) => {
    e.stopPropagation()
    stopPlayback()
    const data = await window.api.recording.readDataUrl(recordingPath)
    if (!data.success || !data.dataUrl) {
      setStatusMsg(data.error || t('history.recordingMissing'))
      setTimeout(() => setStatusMsg(''), 2500)
      return
    }
    const audio = new Audio(data.dataUrl)
    audioRef.current = audio
    setPlayingId(recordId)
    setStatusMsg(t('history.playingRecording'))
    audio.onended = () => {
      setPlayingId(null)
      setStatusMsg('')
      audioRef.current = null
    }
    try {
      await audio.play()
    } catch {
      setPlayingId(null)
      setStatusMsg(t('history.recordingMissing'))
      setTimeout(() => setStatusMsg(''), 2500)
    }
  }

  const handleRevealRecording = async (recordingPath: string, e: MouseEvent) => {
    e.stopPropagation()
    const result = await window.api.recording.revealFile(recordingPath)
    if (!result.success) {
      setStatusMsg(result.error || t('history.recordingMissing'))
      setTimeout(() => setStatusMsg(''), 2500)
    }
  }

  const resultIcon = (result: string) => {
    const colorClass =
      result === 'missed'
        ? 'text-danger'
        : result === 'answered'
          ? 'text-success'
          : result === 'rejected'
            ? 'text-warning'
            : 'text-text-muted'

    switch (result) {
      case 'missed':
        return <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" className={colorClass}><path d="M22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.5 19.5 0 0 1-6-6 19.79 19.79 0 0 1-3.07-8.67A2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72"/><line x1="1" y1="1" x2="23" y2="23"/></svg>
      case 'answered':
        return <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" className={colorClass}><path d="M22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.5 19.5 0 0 1-6-6 19.79 19.79 0 0 1-3.07-8.67A2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72"/></svg>
      case 'rejected':
        return <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" className={colorClass}><path d="M22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.5 19.5 0 0 1-6-6 19.79 19.79 0 0 1-3.07-8.67A2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72"/><line x1="1" y1="1" x2="23" y2="23"/></svg>
      default:
        return <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" className={colorClass}><path d="M22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.5 19.5 0 0 1-6-6 19.79 19.79 0 0 1-3.07-8.67A2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72"/></svg>
    }
  }

  const directionIcon = (dir: string) =>
    dir === 'outbound' ? (
      <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><polyline points="15 17 20 12 15 7"/><path d="M4 18v-2a4 4 0 0 1 4-4h12"/></svg>
    ) : (
      <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><polyline points="9 17 4 12 9 7"/><path d="M20 18v-2a4 4 0 0 0-4-4H4"/></svg>
    )

  const tabs: { id: Filter; label: string; count: number }[] = [
    { id: 'all', label: t('history.all'), count: records.length },
    { id: 'missed', label: t('history.missed'), count: records.filter(r => r.result === 'missed').length },
    { id: 'dialed', label: t('history.dialed'), count: records.filter(r => r.direction === 'outbound').length },
    { id: 'received', label: t('history.received'), count: records.filter(r => r.direction === 'inbound' && r.result === 'answered').length },
  ]

  return (
    <div className="flex flex-col h-full">
      {/* Header */}
      <div className="flex items-center justify-between gap-2 mb-4">
        <h1 className="text-lg font-semibold text-text">{t('history.title')}</h1>
        <div className="flex items-center gap-2 flex-shrink-0">
          {/* NOTE: دکمه پوشه ضبط موقتاً غیرفعال شده است
          {developerUnlocked && (
          <button
            type="button"
            onClick={() => window.api.recording.openFolder()}
            className="text-xs text-text-muted hover:text-accent transition-colors"
          >
            {t('history.openRecordings')}
          </button>
          )}
          */}
          {records.length > 0 && (
            <button onClick={clearAll} className="text-xs text-text-muted hover:text-error transition-colors">
              {t('history.clearAll')}
            </button>
          )}
        </div>
      </div>

      {statusMsg && (
        <p className="text-[11px] text-text-muted mb-2">{statusMsg}</p>
      )}

      {/* Tabs */}
      <div className="flex gap-1 mb-4 p-1 bg-bg-surface rounded-xl">
        {tabs.map((tab) => (
          <button
            key={tab.id}
            onClick={() => setFilter(tab.id)}
            className={`flex-1 py-1.5 px-2 rounded-lg text-xs font-medium transition-all duration-150 ${
              filter === tab.id
                ? 'bg-accent/15 text-accent'
                : 'text-text-secondary hover:text-text'
            }`}
          >
            {tab.label}
            {tab.count > 0 && (
              tab.id === 'missed' ? (
                <span className="ms-1 inline-flex items-center justify-center min-w-[16px] h-4 px-1 rounded-full bg-danger text-text-inverse text-[9px] font-bold align-middle">
                  {tab.count}
                </span>
              ) : (
                <span className="ms-1 text-[10px] opacity-70">({tab.count})</span>
              )
            )}
          </button>
        ))}
      </div>

      {/* List */}
      <div className="flex-1 overflow-y-auto space-y-1">
        {filtered.length === 0 ? (
          <div className="flex flex-col items-center justify-center h-40 text-text-muted">
            <svg width="40" height="40" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" className="mb-2 opacity-50">
              <path d="M22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.5 19.5 0 0 1-6-6 19.79 19.79 0 0 1-3.07-8.67A2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72"/>
            </svg>
            <p className="text-sm">{t('history.empty')}</p>
          </div>
        ) : (
          filtered.map((record) => {
            const isUnknown = !record.number.trim()
            return (
            <div
              key={record.id}
              className={`flex items-center gap-3 p-3 rounded-xl border border-transparent transition-all duration-150 group ${
                isUnknown
                  ? 'hover:bg-bg-surface'
                  : 'hover:bg-bg-surface hover:border-border cursor-pointer'
              }`}
              onClick={() => handleCall(record.number)}
            >
              <div className="flex-shrink-0">
                {resultIcon(record.result)}
              </div>
              <div className="flex-1 min-w-0">
                <div className="flex items-center gap-2">
                  <span className="text-sm font-medium text-text truncate">
                    {record.name || record.number || t('history.unknown')}
                  </span>
                  <span className="text-text-muted">{directionIcon(record.direction)}</span>
                  {record.result === 'missed' && (
                    <span className="px-1.5 py-0.5 rounded-full bg-error/15 text-error text-[9px] font-bold flex-shrink-0">
                      {t('history.missedBadge')}
                    </span>
                  )}
                  {record.result === 'busy' && (
                    <span className="px-1.5 py-0.5 rounded-full bg-warning/15 text-warning text-[9px] font-bold flex-shrink-0">
                      {t('history.busyBadge')}
                    </span>
                  )}
                  {/* NOTE: نشان و دکمه‌های ضبط تماس موقتاً غیرفعال شده‌اند — به کاربر نمایش داده نمی‌شوند
                  {record.recordingPath && (
                    <span className="px-1.5 py-0.5 rounded-full bg-accent/15 text-accent text-[9px] font-bold flex-shrink-0">
                      {t('history.recording')}
                    </span>
                  )}
                  */}
                </div>
                {isUnknown ? (
                  <p className="text-xs text-text-muted truncate">{t('history.unknown')}</p>
                ) : (
                  <p className="text-xs text-text-secondary font-mono truncate" dir="ltr">{record.number}</p>
                )}
                {/* NOTE: بخش پخش ضبط تماس موقتاً غیرفعال شده است
                {record.recordingPath && (
                  <div className="flex items-center gap-2 mt-1.5">
                    <button
                      type="button"
                      className="text-[10px] text-accent hover:underline"
                      onClick={(e) => handlePlayRecording(record.id, record.recordingPath!, e)}
                    >
                      {playingId === record.id ? t('history.playingRecording') : t('history.playRecording')}
                    </button>
                    {developerUnlocked && (
                    <button
                      type="button"
                      className="text-[10px] text-text-muted hover:text-text"
                      onClick={(e) => handleRevealRecording(record.recordingPath!, e)}
                    >
                      {t('history.showRecording')}
                    </button>
                    )}
                  </div>
                )}
                */}
              </div>
              <div className="text-end flex-shrink-0">
                <p className="text-xs text-text-muted">{formatDate(record.timestamp)}</p>
                {record.duration > 0 && (
                  <p className="text-[10px] text-text-muted">{formatDuration(record.duration)}</p>
                )}
              </div>
            </div>
            )
          })
        )}
      </div>
    </div>
  )
}
