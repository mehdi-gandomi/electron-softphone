import { useState, useEffect, useRef, useCallback } from 'react'
import { useSipStore } from '../../stores/sipStore'
import { useI18n } from '../../lib/i18n'

interface LogEntry {
  timestamp: number
  direction: 'sent' | 'recv' | 'error' | 'info'
  message: string
  raw?: string
}

function formatTime(ts: number) {
  return new Date(ts).toLocaleTimeString('en-US', {
    hour12: false,
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    fractionalSecondDigits: 3,
  } as Intl.DateTimeFormatOptions)
}

function directionIcon(dir: string) {
  switch (dir) {
    case 'sent': return '>>>'
    case 'recv': return '<<<'
    case 'error': return '!!!'
    case 'info': return '---'
    default: return '   '
  }
}

function logsToText(logs: LogEntry[]) {
  return logs.map((l) =>
    `[${formatTime(l.timestamp)}] ${directionIcon(l.direction)} ${l.message}${l.raw ? `\n${l.raw}` : ''}`
  ).join('\n\n')
}

/** Keep the client-side list bounded to match the main process buffer cap. */
const MAX_CLIENT_LOG = 2000

export function DebugLog() {
  const { t } = useI18n()
  const [logs, setLogs] = useState<LogEntry[]>([])
  const [autoRefresh, setAutoRefresh] = useState(true)
  const [filter, setFilter] = useState<'all' | 'sent' | 'recv' | 'error' | 'info' | 'call'>('all')
  const [search, setSearch] = useState('')
  const [selectedLog, setSelectedLog] = useState<LogEntry | null>(null)
  const [showRaw, setShowRaw] = useState(false)
  const [copyDone, setCopyDone] = useState(false)
  const [saveMsg, setSaveMsg] = useState('')
  const [logFilePath, setLogFilePath] = useState('')
  const [emulateCallerId, setEmulateCallerId] = useState('09121234567')
  const [emulateCallerName, setEmulateCallerName] = useState('Caller')
  const [emulateIssabelId, setEmulateIssabelId] = useState('')
  const [emulateMsg, setEmulateMsg] = useState('')
  const [emulating, setEmulating] = useState(false)
  const [realtime, setRealtime] = useState(false)
  const [bootOpen, setBootOpen] = useState(false)
  const [bootLines, setBootLines] = useState<string[]>([])
  const [bootPath, setBootPath] = useState('')
  const [bootError, setBootError] = useState('')
  const [bootLoading, setBootLoading] = useState(false)
  const scrollRef = useRef<HTMLDivElement>(null)
  const stickToBottomRef = useRef(true)
  const sipStatus = useSipStore((s) => s.status)
  const sipError = useSipStore((s) => s.errorMessage)

  const fetchLogs = async () => {
    try {
      const logData = await window.api.sip.getLog()
      setLogs(logData as LogEntry[])
    } catch {}
  }

  useEffect(() => {
    fetchLogs()
    window.api.debug.getLogFilePath().then((p) => setLogFilePath(p || '')).catch(() => {})
  }, [])

  // Polling only makes sense when real-time push isn't on — the two modes
  // would otherwise fight over the same list.
  useEffect(() => {
    if (realtime || !autoRefresh) return
    const interval = setInterval(fetchLogs, 1000)
    return () => clearInterval(interval)
  }, [realtime, autoRefresh])

  const handleLogEntry = useCallback((...args: unknown[]) => {
    const entry = args[0] as LogEntry
    if (!entry || typeof entry.timestamp !== 'number') return
    setLogs((prev) => {
      const next = prev.concat(entry)
      return next.length > MAX_CLIENT_LOG ? next.slice(next.length - MAX_CLIENT_LOG) : next
    })
  }, [])

  useEffect(() => {
    if (!realtime) return
    window.api.on('sip:log-entry', handleLogEntry)
    void window.api.sip
      .setRealtimeLog(true)
      .then((res) => {
        if (!res.success) setRealtime(false)
      })
      .catch(() => setRealtime(false))
    return () => {
      window.api.off('sip:log-entry', handleLogEntry)
      void window.api.sip.setRealtimeLog(false)
    }
  }, [realtime, handleLogEntry])

  const needle = search.trim().toLowerCase()
  const filtered = logs.filter((l) => {
    if (filter === 'call' && !l.message.includes('[call]')) return false
    if (filter !== 'all' && filter !== 'call' && l.direction !== filter) return false
    if (!needle) return true
    return (
      l.message.toLowerCase().includes(needle) ||
      (l.raw || '').toLowerCase().includes(needle)
    )
  })
  const errorCount = logs.filter((l) => l.direction === 'error').length
  const callCount = logs.filter((l) => l.message.includes('[call]')).length

  // Live tail: jump to the newest entry as it streams in, unless the operator
  // has manually scrolled up to read older lines.
  useEffect(() => {
    if (!realtime || !stickToBottomRef.current) return
    const el = scrollRef.current
    if (el) el.scrollTop = el.scrollHeight
  }, [filtered, realtime])

  const directionColor = (dir: string) => {
    switch (dir) {
      case 'sent': return 'text-accent'
      case 'recv': return 'text-success'
      case 'error': return 'text-error'
      case 'info': return 'text-warning'
      default: return 'text-text-muted'
    }
  }

  const handleEmulateIncoming = async () => {
    setEmulating(true)
    setEmulateMsg('')
    try {
      const result = await window.api.debug.emulateIncomingCall({
        callerId: emulateCallerId,
        callerName: emulateCallerName,
        issabelId: emulateIssabelId || undefined,
      })
      if (result.success) {
        setEmulateMsg(
          result.blocked
            ? t('debug.emulateBlocked')
            : t('debug.emulateOk', { id: result.callId || '' })
        )
      } else {
        setEmulateMsg(result.error || t('debug.emulateFailed'))
      }
    } catch (err) {
      setEmulateMsg(err instanceof Error ? err.message : t('debug.emulateFailed'))
    } finally {
      setEmulating(false)
      setTimeout(() => setEmulateMsg(''), 4000)
    }
  }

  const handleReconnect = async () => {
    const result = await window.api.sip.reconnect()
    if (!result.success) {
      useSipStore.getState().setStatus('failed', 0, result.error || t('debug.reconnectFailed'))
    }
    fetchLogs()
  }

  const handleClear = async () => {
    await window.api.sip.clearLog()
    setLogs([])
    setSelectedLog(null)
  }

  const handleCopy = async () => {
    const text = logsToText(filtered)
    try {
      const ok = await window.api.clipboard.writeText(text)
      if (!ok) throw new Error('clipboard failed')
      setCopyDone(true)
      setTimeout(() => setCopyDone(false), 1500)
    } catch {
      setSaveMsg(t('debug.copyFailed'))
      setTimeout(() => setSaveMsg(''), 2000)
    }
  }

  const handleSave = async () => {
    const text = logsToText(logs)
    const result = await window.api.debug.saveLog(text)
    if (result.success && result.path) {
      setSaveMsg(t('debug.saved', { path: result.path }))
    } else if (result.error && result.error !== 'Cancelled') {
      setSaveMsg(result.error)
    }
    setTimeout(() => setSaveMsg(''), 4000)
  }

  const handleOpenFolder = async () => {
    await window.api.debug.openLogsFolder()
  }

  // The main-process boot trail: the only log that exists when the window never did.
  const fetchBootTrace = async () => {
    setBootLoading(true)
    setBootError('')
    try {
      const res = await window.api.boot.trace(300)
      if (res.error) {
        setBootError(res.error)
        setBootLines([])
        return
      }
      setBootLines(res.lines || [])
      setBootPath(res.path || '')
    } catch (err) {
      setBootError(err instanceof Error ? err.message : String(err))
    } finally {
      setBootLoading(false)
    }
  }

  const handleCopyBootTrace = async () => {
    try {
      const ok = await window.api.clipboard.writeText(bootLines.join('\n'))
      if (!ok) throw new Error('clipboard failed')
      setSaveMsg(t('debug.copied'))
    } catch {
      setSaveMsg(t('debug.copyFailed'))
    }
    setTimeout(() => setSaveMsg(''), 2000)
  }

  const filterLabels: Record<typeof filter, string> = {
    all: t('debug.filter.all'),
    call: t('debug.filter.call'),
    sent: t('debug.filter.sent'),
    recv: t('debug.filter.recv'),
    error: t('debug.filter.error'),
    info: t('debug.filter.info'),
  }

  return (
    <div className="flex flex-col h-full">
      <div className="flex items-center justify-between mb-3">
        <div>
          <h1 className="text-lg font-semibold text-text">{t('debug.title')}</h1>
          <p className="text-[11px] text-text-muted mt-0.5">
            {t('debug.subtitle')}
          </p>
        </div>
        <div className="flex items-center gap-2 flex-wrap justify-end">
          <button onClick={handleReconnect} className="btn-primary text-xs py-1 px-3">
            {t('debug.reconnect')}
          </button>
          <button onClick={handleCopy} className="btn-ghost text-xs py-1 px-3">
            {copyDone ? t('debug.copied') : t('debug.copy')}
          </button>
          <button onClick={handleSave} className="btn-ghost text-xs py-1 px-3">
            {t('debug.save')}
          </button>
          <button onClick={handleOpenFolder} className="btn-ghost text-xs py-1 px-3">
            {t('debug.openFolder')}
          </button>
          <button onClick={handleClear} className="btn-ghost text-xs py-1 px-3">
            {t('debug.clear')}
          </button>
          <button onClick={fetchLogs} className="btn-ghost text-xs py-1 px-3">
            {t('debug.refresh')}
          </button>
        </div>
      </div>

      {(saveMsg || logFilePath) && (
        <div className="mb-2 text-[11px] text-text-muted break-all">
          {saveMsg && <div className="text-success mb-1">{saveMsg}</div>}
          {logFilePath && (
            <div>
              {t('debug.autoLog')} <span className="text-text-secondary">{logFilePath}</span>
            </div>
          )}
        </div>
      )}

      <div className="mb-3 rounded-xl border border-border bg-bg-surface p-3 space-y-2">
        <div>
          <h2 className="text-sm font-semibold text-text">{t('debug.emulateTitle')}</h2>
          <p className="text-[11px] text-text-muted mt-0.5">{t('debug.emulateHelp')}</p>
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
          <div>
            <label className="block text-[10px] text-text-muted mb-1">{t('debug.emulateCallerId')}</label>
            <input
              type="text"
              value={emulateCallerId}
              onChange={(e) => setEmulateCallerId(e.target.value)}
              className="input-field text-xs font-mono py-1.5"
              dir="ltr"
            />
          </div>
          <div>
            <label className="block text-[10px] text-text-muted mb-1">{t('debug.emulateCallerName')}</label>
            <input
              type="text"
              value={emulateCallerName}
              onChange={(e) => setEmulateCallerName(e.target.value)}
              className="input-field text-xs py-1.5"
            />
          </div>
          <div>
            <label className="block text-[10px] text-text-muted mb-1">{t('debug.emulateIssabelId')}</label>
            <input
              type="text"
              value={emulateIssabelId}
              onChange={(e) => setEmulateIssabelId(e.target.value)}
              className="input-field text-xs font-mono py-1.5"
              dir="ltr"
              placeholder="optional"
            />
          </div>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            disabled={emulating}
            onClick={() => void handleEmulateIncoming()}
            className="btn-primary text-xs py-1.5 px-3"
          >
            {emulating ? t('debug.emulating') : t('debug.emulateIncoming')}
          </button>
          {emulateMsg && (
            <span className="text-[11px] text-text-secondary break-all">{emulateMsg}</span>
          )}
        </div>
      </div>

      <div className="mb-3 rounded-xl border border-border bg-bg-surface p-3 space-y-2">
        <button
          type="button"
          onClick={() => {
            const next = !bootOpen
            setBootOpen(next)
            if (next && bootLines.length === 0) void fetchBootTrace()
          }}
          className="w-full flex items-center justify-between gap-2 text-start"
        >
          <span className="text-sm font-semibold text-text">{t('debug.bootTrace')}</span>
          <span className="text-[11px] text-text-muted flex-shrink-0">
            {bootOpen ? t('debug.bootTraceHide') : t('debug.bootTraceShow')}
          </span>
        </button>
        <p className="text-[11px] text-text-muted">{t('debug.bootTraceHelp')}</p>
        {bootOpen && (
          <>
            <div className="flex items-center gap-2 flex-wrap">
              <button
                type="button"
                onClick={() => void fetchBootTrace()}
                disabled={bootLoading}
                className="btn-ghost text-xs py-1 px-3"
              >
                {t('debug.refresh')}
              </button>
              <button
                type="button"
                onClick={() => void handleCopyBootTrace()}
                disabled={bootLines.length === 0}
                className="btn-ghost text-xs py-1 px-3"
              >
                {t('debug.copy')}
              </button>
              <button
                type="button"
                onClick={() => void window.api.boot.openTrace()}
                className="btn-ghost text-xs py-1 px-3"
              >
                {t('debug.openFolder')}
              </button>
            </div>
            {bootError && <div className="text-[11px] text-error break-all">{bootError}</div>}
            {bootPath && (
              <div className="text-[11px] text-text-muted break-all" dir="ltr">
                {bootPath}
              </div>
            )}
            {bootLines.length > 0 && (
              <pre
                dir="ltr"
                className="bg-bg p-2 rounded-lg border border-border text-[10px] text-text-secondary leading-4 max-h-56 overflow-y-auto whitespace-pre-wrap break-all font-mono"
              >
                {bootLines.join('\n')}
              </pre>
            )}
          </>
        )}
      </div>

      <div className={`mb-3 px-3 py-2 rounded-xl border text-xs ${
        sipStatus === 'registered' ? 'bg-success/10 border-success/30 text-success' :
        sipStatus === 'connecting' ? 'bg-warning/10 border-warning/30 text-warning' :
        sipStatus === 'failed' ? 'bg-error/10 border-error/30 text-error' :
        'bg-bg-surface border-border text-text-secondary'
      }`}>
        <span className="font-medium">{t('debug.registration', { status: sipStatus })}</span>
        {sipError && <span className="ms-2 opacity-90">— {sipError}</span>}
        {errorCount > 0 && (
          <span className="ms-2 text-error font-medium">{t('debug.errorsInLog', { count: errorCount })}</span>
        )}
      </div>

      <div className="flex items-center gap-3 mb-3 flex-wrap">
        <div className="flex gap-1 p-1 bg-bg-surface rounded-lg">
          {(['all', 'call', 'sent', 'recv', 'error', 'info'] as const).map((f) => (
            <button
              key={f}
              onClick={() => setFilter(f)}
              className={`px-2 py-1 rounded text-[11px] font-medium transition-colors ${
                filter === f ? 'bg-accent/15 text-accent' : 'text-text-muted hover:text-text'
              }`}
            >
              {filterLabels[f]}
              {f === 'error' && errorCount > 0 ? ` (${errorCount})` : ''}
              {f === 'call' && callCount > 0 ? ` (${callCount})` : ''}
            </button>
          ))}
        </div>
        <input
          type="search"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder={t('debug.searchPlaceholder')}
          className="input-field text-xs py-1 px-2 w-44 font-mono"
          dir="ltr"
          aria-label={t('debug.search')}
        />
        <label className="flex items-center gap-2 text-xs text-text-secondary cursor-pointer">
          <input
            type="checkbox"
            checked={realtime}
            onChange={(e) => setRealtime(e.target.checked)}
            className="accent-accent"
          />
          {t('debug.realtime')}
        </label>
        <label
          className={`flex items-center gap-2 text-xs cursor-pointer ${
            realtime ? 'text-text-muted opacity-50 pointer-events-none' : 'text-text-secondary'
          }`}
          title={realtime ? t('debug.realtimeHint') : undefined}
        >
          <input
            type="checkbox"
            checked={autoRefresh && !realtime}
            disabled={realtime}
            onChange={(e) => setAutoRefresh(e.target.checked)}
            className="accent-accent"
          />
          {t('debug.autoRefresh')}
        </label>
        {realtime && (
          <span className="flex items-center gap-1.5 text-[10px] font-bold text-success">
            <span className="w-1.5 h-1.5 rounded-full bg-success animate-pulse" />
            {t('debug.live')}
          </span>
        )}
        <span className="text-[10px] text-text-muted ms-auto">{t('debug.entries', { count: filtered.length })}</span>
      </div>

      <div
        ref={scrollRef}
        onScroll={(e) => {
          const el = e.currentTarget
          stickToBottomRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40
        }}
        className="flex-1 overflow-y-auto bg-bg rounded-xl border border-border p-2 font-mono text-[11px] leading-5 min-h-[200px]"
      >
        {filtered.length === 0 ? (
          <div className="text-text-muted text-center py-8">
            {logs.length === 0
              ? t('debug.empty')
              : t('debug.noMatch')}
          </div>
        ) : (
          <>
            {filtered.map((log, i) => (
              <div
                key={i}
                onClick={() => setSelectedLog(selectedLog === log ? null : log)}
                className={`flex gap-2 px-2 py-0.5 rounded cursor-pointer hover-overlay transition-colors ${
                  selectedLog === log ? 'bg-accent/10' : ''
                } ${log.direction === 'error' ? 'bg-error/5' : ''} ${
                  log.message.includes('[call]') ? 'bg-warning/5' : ''
                }`}
              >
                <span className="text-text-muted flex-shrink-0">{formatTime(log.timestamp)}</span>
                <span className={`${directionColor(log.direction)} flex-shrink-0 w-5 text-center font-bold`}>
                  {directionIcon(log.direction)}
                </span>
                <span className="text-text break-all">{log.message}</span>
              </div>
            ))}
          </>
        )}
      </div>

      {selectedLog && selectedLog.raw && (
        <div className="mt-3">
          <button
            onClick={() => setShowRaw(!showRaw)}
            className="text-xs text-accent hover:text-accent-hover mb-2"
          >
            {showRaw ? t('debug.hideRaw') : t('debug.showRaw')}
          </button>
          {showRaw && (
            <pre className="bg-bg p-3 rounded-xl border border-border overflow-x-auto text-[10px] text-text-secondary leading-4 max-h-48 overflow-y-auto whitespace-pre-wrap break-all">
              {selectedLog.raw}
            </pre>
          )}
        </div>
      )}
    </div>
  )
}
