import { useState, useEffect, useRef, useCallback, type KeyboardEvent, type ReactNode } from 'react'
import { Delete } from 'lucide-react'
import { useCallStore } from '../../stores/callStore'
import { useHistoryStore } from '../../stores/historyStore'
import { useI18n } from '../../lib/i18n'
import { formatDuration, formatNumber } from '../../lib/utils'
import {
  NuisanceType,
  NUISANCE_TYPE_IDS,
  type CallInfo,
  type NuisanceTypeId,
} from '../../../shared/types'

const FA_DIGITS: Record<string, string> = {
  '0': '۰', '1': '۱', '2': '۲', '3': '۳', '4': '۴',
  '5': '۵', '6': '۶', '7': '۷', '8': '۸', '9': '۹',
  '*': '*', '#': '#',
}

const TRANSFER_KEYS = [
  { num: '1', letters: '' },
  { num: '2', letters: 'ABC' },
  { num: '3', letters: 'DEF' },
  { num: '4', letters: 'GHI' },
  { num: '5', letters: 'JKL' },
  { num: '6', letters: 'MNO' },
  { num: '7', letters: 'PQRS' },
  { num: '8', letters: 'TUV' },
  { num: '9', letters: 'WXYZ' },
  { num: '*', letters: '' },
  { num: '0', letters: '' },
  { num: '+', letters: '' },
]

function isTransferNoAnswer(message?: string): boolean {
  const msg = (message || '').toLowerCase()
  return (
    msg === 'no_answer' ||
    msg.includes('timed out') ||
    /\b(408|480|487)\b/.test(msg)
  )
}

function isEstablished(state: CallInfo['state']) {
  return (
    state === 'active' ||
    state === 'holding' ||
    state === 'connecting' ||
    state === 'outgoing' ||
    state === 'ringing'
  )
}

export function ActiveCall() {
  const calls = useCallStore((s) => s.calls)
  const incomingCall = useCallStore((s) => s.incomingCall)
  const list = Array.from(calls.values())
  const live =
    list.find((c) => isEstablished(c.state)) ||
    list.find((c) => c.state === 'incoming')
  const endedNotice = list.find((c) => c.state === 'ended' && c.endReason)
  const activeCall = live || endedNotice
  const waitingCall =
    activeCall && isEstablished(activeCall.state)
      ? list.find((c) => c.state === 'incoming' && c.id !== activeCall.id) ||
        (incomingCall && incomingCall.id !== activeCall.id ? incomingCall : null)
      : null

  if (!activeCall) return null

  return <ActiveCallPanel call={activeCall} waitingCall={waitingCall} />
}

function ActiveCallPanel({
  call,
  waitingCall,
}: {
  call: CallInfo
  waitingCall?: CallInfo | null
}) {
  const { t, isRtl, locale } = useI18n()
  const [duration, setDuration] = useState(0)
  const [showDtmf, setShowDtmf] = useState(false)
  const [transferTarget, setTransferTarget] = useState('')
  const [showTransfer, setShowTransfer] = useState(false)
  const [transferStatus, setTransferStatus] = useState<string | null>(null)
  const [showNuisance, setShowNuisance] = useState(false)
  const [nuisanceType, setNuisanceType] = useState<NuisanceTypeId>(NuisanceType.SILENCE)
  const [nuisanceBusy, setNuisanceBusy] = useState(false)
  const [nuisanceMsg, setNuisanceMsg] = useState('')
  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null)
  const transferPadRef = useRef<HTMLFormElement | null>(null)

  const answered = call.state === 'active' || call.state === 'holding'
  const historyRecords = useHistoryStore((s) => s.records)
  const recentTransferTargets = historyRecords
    .map((r) => r.number.trim())
    .filter((n) => n && n !== call.remoteNumber)
    .filter((n, i, all) => all.indexOf(n) === i)
    .slice(0, 4)

  useEffect(() => {
    if (answered) return
    setShowTransfer(false)
    setTransferTarget('')
  }, [answered])

  useEffect(() => {
    if (!showTransfer) return
    transferPadRef.current?.focus()
  }, [showTransfer])

  useEffect(() => {
    const onTransfer = (...args: unknown[]) => {
      const data = args[0] as { callId: string; status: string; message?: string }
      if (data.callId !== call.id) return
      if (data.status === 'started' || data.status === 'accepted' || data.status === 'progress') {
        setTransferStatus(
          data.message
            ? t('call.transferringWithMsg', { message: data.message })
            : t('call.transferring')
        )
      } else if (data.status === 'failed') {
        setTransferStatus(
          isTransferNoAnswer(data.message)
            ? t('call.transferNoAnswer')
            : data.message || t('call.transferFailed')
        )
        setTimeout(() => setTransferStatus(null), 4000)
      } else if (data.status === 'complete') {
        setTransferStatus(t('call.transferComplete'))
      }
    }
    window.api.on('sip:transfer-status', onTransfer)
    return () => window.api.off('sip:transfer-status', onTransfer)
  }, [call.id, t])

  useEffect(() => {
    if (timerRef.current) {
      clearInterval(timerRef.current)
      timerRef.current = null
    }

    if (call.state === 'active' || call.state === 'holding') {
      const base = call.answerTime || call.startTime
      const tick = () => setDuration(Math.max(0, Math.floor((Date.now() - base) / 1000)))
      tick()
      timerRef.current = setInterval(tick, 1000)
    } else {
      setDuration(0)
    }

    return () => {
      if (timerRef.current) clearInterval(timerRef.current)
    }
  }, [call.state, call.answerTime, call.startTime])

  useEffect(() => {
    if (!answered) {
      setShowNuisance(false)
      setNuisanceMsg('')
      setNuisanceType(NuisanceType.SILENCE)
    }
  }, [answered])

  const handleMute = useCallback(() => {
    window.api.sip.muteCall(call.id, !call.isMuted)
  }, [call.id, call.isMuted])

  const handleHold = useCallback(() => {
    if (call.isOnHold || call.state === 'holding') {
      window.api.sip.unholdCall(call.id)
    } else {
      window.api.sip.holdCall(call.id)
    }
  }, [call.id, call.isOnHold, call.state])

  const handleHangupAndAnswer = useCallback(async () => {
    if (!waitingCall) return
    const waitingId = waitingCall.id
    const currentId = call.id
    await window.api.sip.hangupCall(currentId)
    const result = await window.api.sip.answerCall(waitingId)
    if (!result?.success) {
      console.error('answer waiting call failed', result)
    }
  }, [call.id, waitingCall])

  const handleHangup = useCallback(() => {
    window.api.sip.hangupCall(call.id)
  }, [call.id])

  const handleDismiss = useCallback(() => {
    useCallStore.getState().removeCall(call.id)
  }, [call.id])

  const handleDtmf = useCallback((digit: string) => {
    window.api.sip.sendDtmf(call.id, digit)
  }, [call.id])

  const handleTransferDigit = useCallback((digit: string) => {
    setTransferTarget((prev) => prev + digit)
  }, [])

  const handleTransferBackspace = useCallback(() => {
    setTransferTarget((prev) => prev.slice(0, -1))
  }, [])

  const handleTransfer = useCallback(() => {
    const dest = transferTarget.trim()
    if (!dest || !answered) return
    setTransferStatus(t('call.transferring'))
    window.api.sip.transferCall(call.id, dest)
    setShowTransfer(false)
    setTransferTarget('')
  }, [answered, call.id, transferTarget, t])

  const handleTransferKeyDown = useCallback((e: KeyboardEvent) => {
    if (e.key >= '0' && e.key <= '9') {
      e.preventDefault()
      handleTransferDigit(e.key)
    } else if (e.key === '*' || e.key === '#' || e.key === '+') {
      e.preventDefault()
      handleTransferDigit(e.key)
    } else if (e.key === '=' && e.shiftKey) {
      e.preventDefault()
      handleTransferDigit('+')
    } else if (e.key === 'Backspace') {
      e.preventDefault()
      handleTransferBackspace()
    } else if (e.key === 'Enter') {
      e.preventDefault()
      handleTransfer()
    } else if (e.key === 'Escape') {
      e.preventDefault()
      setShowTransfer(false)
    }
  }, [handleTransferDigit, handleTransferBackspace, handleTransfer])

  const handleNuisanceSubmit = useCallback(async () => {
    setNuisanceBusy(true)
    setNuisanceMsg('')
    try {
      const label = t(`call.nuisance.type.${nuisanceType}`)
      const result = await window.api.socket.emitNuisance({
        callId: call.id,
        nuisanceType,
        nuisanceLabel: label,
      })
      if (result.success) {
        setNuisanceMsg(t('call.nuisance.sent'))
        // End the call after the report is emitted (emit needs an active call id).
        window.api.sip.hangupCall(call.id)
        setShowNuisance(false)
        setNuisanceMsg('')
        setNuisanceType(NuisanceType.SILENCE)
      } else {
        setNuisanceMsg(result.error || t('call.nuisance.failed'))
      }
    } catch (err) {
      setNuisanceMsg(err instanceof Error ? err.message : t('call.nuisance.failed'))
    } finally {
      setNuisanceBusy(false)
    }
  }, [call.id, nuisanceType, t])

  const failed = call.state === 'ended' && !!call.endReason
  const failLabelKey =
    call.endReason === 'busy' ? 'call.busy' :
    call.endReason === 'declined' ? 'call.declined' :
    call.endReason === 'unavailable' ? 'call.unavailable' :
    'call.failed'

  const stateLabel =
    failed ? t(failLabelKey) :
    transferStatus ? transferStatus :
    call.state === 'holding' ? t('call.onHold', { duration: formatDuration(duration) }) :
    call.state === 'active' ? formatDuration(duration) :
    call.state === 'outgoing' ? t('call.calling') :
    call.state === 'ringing' ? t('call.ringing') :
    call.state === 'connecting' ? t('call.connecting') :
    call.state

  const hasCallerNumber = Boolean(call.remoteNumber?.trim())
  const callerLabel = hasCallerNumber ? call.remoteNumber : t('incoming.noNumber')
  const displayName = call.remoteName?.trim() || ''
  const showDisplayName =
    Boolean(displayName) && displayName !== call.remoteNumber
  const onHold = call.isOnHold || call.state === 'holding'

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center backdrop-blur-md animate-fade-in p-3"
      style={{ backgroundColor: 'var(--overlay-backdrop-strong)' }}
      dir={isRtl ? 'rtl' : 'ltr'}
    >
      <div className="w-[380px] max-w-[92vw] max-h-[92vh] overflow-y-auto bg-bg-surface emergency-panel rounded-3xl p-6 shadow-2xl animate-scale-in">
        {waitingCall && (
          <div className="mb-4 -mt-1 flex items-center gap-2 rounded-xl border border-warning/40 bg-warning/10 px-3 py-2">
            <p className="min-w-0 flex-1 text-[11px] font-semibold text-warning leading-snug">
              {t('call.waitingLine', {
                number:
                  waitingCall.remoteNumber?.trim() ||
                  waitingCall.remoteName?.trim() ||
                  t('incoming.noNumber'),
              })}
            </p>
            <button
              type="button"
              onClick={() => void handleHangupAndAnswer()}
              className="flex-shrink-0 rounded-lg bg-success px-2 py-1 text-[10px] font-bold text-text-inverse hover:bg-success-hover active:scale-95"
            >
              {t('call.hangupAndAnswer')}
            </button>
          </div>
        )}
        <div className="text-center mb-1">
          <p className="text-[11px] text-accent font-semibold mb-2">
            {failed ? t('call.resultTitle') : t('call.activeTitle')}
          </p>
          <h2
            className={`text-2xl font-bold tracking-wide ${
              hasCallerNumber ? 'text-text' : 'text-text-secondary'
            }`}
            dir={hasCallerNumber ? 'ltr' : undefined}
          >
            {callerLabel}
          </h2>
          {showDisplayName && (
            <p className="text-sm text-text-secondary mt-1">{displayName}</p>
          )}
        </div>
        <p className={`text-center mb-1 ${
          failed && call.endReason === 'busy' ? 'text-lg font-semibold text-warning' :
          failed ? 'text-lg font-semibold text-error' :
          call.state === 'active' ? 'text-sm font-mono text-success' :
          call.state === 'holding' ? 'text-sm font-mono text-warning' :
          'text-sm font-mono text-accent'
        }`}>
          {stateLabel}
        </p>
        {failed && call.endReason === 'busy' && (
          <p className="text-center text-sm text-text-secondary mb-6">{t('call.busyHint')}</p>
        )}
        {failed && call.endReason !== 'busy' && <div className="mb-6" />}
        {!failed && <div className="mb-5" />}

        {showDtmf && (
          <div className="mb-5 p-3 bg-bg rounded-xl animate-slide-up border border-border">
            <div className="grid grid-cols-4 gap-2" dir="ltr">
              {['1','2','3','4','5','6','7','8','9','*','0','#'].map((d) => (
                <button
                  key={d}
                  onClick={() => handleDtmf(d)}
                  className="h-10 rounded-lg dial-key border border-border text-text font-mono text-sm transition-colors active:scale-95"
                >
                  {d}
                </button>
              ))}
            </div>
          </div>
        )}

        {showTransfer && answered && (
          <form
            ref={transferPadRef}
            tabIndex={0}
            className="mb-5 p-3 bg-bg rounded-xl animate-slide-up border border-border outline-none"
            onKeyDown={handleTransferKeyDown}
            onSubmit={(e) => {
              e.preventDefault()
              handleTransfer()
            }}
          >
            <div className="flex items-center gap-1.5 mb-2">
              <div className="flex-1 min-w-0 min-h-[36px] flex items-center justify-center">
                <span className="text-xl font-semibold tracking-wide text-text break-all leading-tight text-center" dir="ltr">
                  {transferTarget ? formatNumber(transferTarget) : (
                    <span className="text-text-muted text-[13px] font-normal">{t('call.transferPlaceholder')}</span>
                  )}
                </span>
              </div>
              <button
                type="button"
                onClick={handleTransferBackspace}
                disabled={!transferTarget}
                className={`w-9 h-9 flex-shrink-0 rounded-full border border-border flex items-center justify-center transition-all ${
                  transferTarget ? 'dial-key text-text-secondary hover:text-text' : 'opacity-25 cursor-default'
                }`}
                aria-label={t('dialpad.backspace')}
              >
                <Delete size={16} />
              </button>
            </div>
            <div className="grid grid-cols-3 gap-1.5 mb-2" dir="ltr">
              {TRANSFER_KEYS.map(({ num, letters }) => (
                <button
                  key={num}
                  type="button"
                  onClick={() => handleTransferDigit(num)}
                  className="dial-key h-10 rounded-xl border border-border hover:border-accent/40 flex flex-col items-center justify-center active:scale-95"
                >
                  <span className="text-base font-semibold text-text tabular-nums leading-none">
                    {locale === 'fa' ? (FA_DIGITS[num] || num) : num}
                  </span>
                  {letters ? (
                    <span className="text-[7px] text-text-muted tracking-[0.12em] mt-0.5">{letters}</span>
                  ) : null}
                </button>
              ))}
            </div>
            {recentTransferTargets.length > 0 && (
              <div className="flex flex-wrap gap-1.5 mb-2">
                <span className="text-[10px] text-text-muted self-center">{t('call.transferRecent')}</span>
                {recentTransferTargets.map((n) => (
                  <button
                    key={n}
                    type="button"
                    onClick={() => setTransferTarget(n)}
                    className="text-[11px] font-mono px-2 py-0.5 rounded-lg border border-border bg-bg-surface-2 text-text-secondary hover:border-accent hover:text-accent"
                    dir="ltr"
                  >
                    {n}
                  </button>
                ))}
              </div>
            )}
            <div className="flex gap-2">
              <button
                type="submit"
                disabled={!transferTarget.trim()}
                title={transferTarget.trim() ? undefined : t('call.transferNeedNumber')}
                className="btn-primary text-sm flex-1 disabled:opacity-50 disabled:cursor-not-allowed"
              >
                {t('call.transfer')}
              </button>
              <button type="button" onClick={() => setShowTransfer(false)} className="btn-ghost text-sm">
                {t('call.cancel')}
              </button>
            </div>
          </form>
        )}

        {showNuisance && answered && (
          <div className="mb-5 p-3 bg-bg rounded-xl animate-slide-up border border-border space-y-3">
            <p className="text-xs text-text-secondary font-medium">{t('call.nuisance.pick')}</p>
            <div className="grid grid-cols-2 gap-2">
              {NUISANCE_TYPE_IDS.map((id) => (
                <button
                  key={id}
                  type="button"
                  onClick={() => setNuisanceType(id)}
                  className={`flex items-center gap-2 rounded-xl border px-2.5 py-2 text-start transition-all ${
                    nuisanceType === id
                      ? 'border-accent bg-accent/15 text-accent'
                      : 'border-border bg-bg-surface-2 text-text-secondary hover:border-border-hover'
                  }`}
                >
                  <span className="flex-shrink-0">{nuisanceIcon(id)}</span>
                  <span className="text-[11px] font-medium leading-snug">{t(`call.nuisance.type.${id}`)}</span>
                </button>
              ))}
            </div>
            <div className="flex gap-2">
              <button
                type="button"
                onClick={() => void handleNuisanceSubmit()}
                disabled={nuisanceBusy}
                className="btn-primary text-sm flex-1 disabled:opacity-50"
              >
                {nuisanceBusy ? t('call.nuisance.sending') : t('call.nuisance.submit')}
              </button>
              <button
                type="button"
                onClick={() => {
                  setShowNuisance(false)
                  setNuisanceMsg('')
                }}
                className="btn-ghost text-sm"
              >
                {t('call.cancel')}
              </button>
            </div>
            {nuisanceMsg ? (
              <p className={`text-[11px] ${nuisanceMsg === t('call.nuisance.sent') ? 'text-success' : 'text-error'}`}>
                {nuisanceMsg}
              </p>
            ) : null}
          </div>
        )}

        {!failed && <div className={`grid gap-2 mb-5 ${answered ? 'grid-cols-5' : 'grid-cols-3'}`}>
          <ControlButton
            active={call.isMuted}
            onClick={handleMute}
            label={t('call.mute')}
            icon={
              call.isMuted ? (
                <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                  <line x1="1" y1="1" x2="23" y2="23"/>
                  <path d="M9 9v3a3 3 0 0 0 5.12 2.12M15 9.34V4a3 3 0 0 0-5.94-.6"/>
                  <path d="M17 16.95A7 7 0 0 1 5 12v-2m14 0v2c0 .76-.13 1.49-.35 2.17"/>
                  <line x1="12" y1="19" x2="12" y2="23"/>
                  <line x1="8" y1="23" x2="16" y2="23"/>
                </svg>
              ) : (
                <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                  <path d="M12 1a3 3 0 0 0-3 3v8a3 3 0 0 0 6 0V4a3 3 0 0 0-3-3z"/>
                  <path d="M19 10v2a7 7 0 0 1-14 0v-2"/>
                  <line x1="12" y1="19" x2="12" y2="23"/>
                  <line x1="8" y1="23" x2="16" y2="23"/>
                </svg>
              )
            }
          />
          <ControlButton
            active={onHold}
            onClick={handleHold}
            label={t('call.hold')}
            icon={
              <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                <rect x="6" y="4" width="4" height="16"/>
                <rect x="14" y="4" width="4" height="16"/>
              </svg>
            }
          />
          <ControlButton
            active={showDtmf}
            onClick={() => {
              setShowDtmf(!showDtmf)
              setShowTransfer(false)
              setShowNuisance(false)
            }}
            label={t('call.keypad')}
            icon={
              <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                <rect x="4" y="2" width="4" height="4" rx="1"/>
                <rect x="10" y="2" width="4" height="4" rx="1"/>
                <rect x="16" y="2" width="4" height="4" rx="1"/>
                <rect x="4" y="8" width="4" height="4" rx="1"/>
                <rect x="10" y="8" width="4" height="4" rx="1"/>
                <rect x="16" y="8" width="4" height="4" rx="1"/>
                <rect x="4" y="14" width="16" height="4" rx="1"/>
              </svg>
            }
          />
          {answered && (
            <ControlButton
              active={!!transferStatus || showTransfer}
              onClick={() => {
                if (transferStatus && !transferStatus.toLowerCase().includes('fail') && !transferStatus.includes('ناموفق')) return
                setShowTransfer(!showTransfer)
                setShowDtmf(false)
                setShowNuisance(false)
              }}
              label={t('call.transfer')}
              icon={
                <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                  <polyline points="17 1 21 5 17 9"/>
                  <path d="M3 11V9a4 4 0 0 1 4-4h14"/>
                  <polyline points="7 23 3 19 7 15"/>
                  <path d="M21 13v2a4 4 0 0 1-4 4H3"/>
                </svg>
              }
            />
          )}
          {answered && (
            <ControlButton
              active={showNuisance}
              onClick={() => {
                setShowNuisance(!showNuisance)
                setShowDtmf(false)
                setShowTransfer(false)
                setNuisanceMsg('')
                if (!showNuisance) setNuisanceType(NuisanceType.SILENCE)
              }}
              label={t('call.nuisance')}
              icon={
                <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                  <path d="M10.68 13.31a16 16 0 0 0 3.41 2.6"/>
                  <path d="M5 5a16 16 0 0 0 1.11 11.05"/>
                  <path d="M18.92 7.2A16 16 0 0 1 20.5 12"/>
                  <path d="M15 5.5A7 7 0 0 1 18 12"/>
                  <circle cx="12" cy="12" r="2"/>
                  <line x1="2" y1="2" x2="22" y2="22"/>
                </svg>
              }
            />
          )}
        </div>}

        <button
          onClick={failed ? handleDismiss : handleHangup}
          className={`w-full h-14 rounded-2xl font-semibold text-base transition-all duration-200 active:scale-95 flex items-center justify-center gap-2 ${
            failed
              ? 'bg-bg-surface-2 hover:bg-bg-surface-3 text-text border border-border'
              : 'bg-danger hover:bg-danger-hover text-text-inverse glow-error'
          }`}
        >
          {!failed && (
            <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2">
              <path d="M10.68 13.31a16 16 0 0 0 6 6l1.27-1.27a2 2 0 0 1 2.11-.45c.907.339 1.85.573 2.81.7A2 2 0 0 1 24 20.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07"/>
              <line x1="1" y1="1" x2="23" y2="23" />
            </svg>
          )}
          {failed ? t('call.dismiss') : t('call.hangup')}
        </button>
      </div>
    </div>
  )
}

function nuisanceIcon(id: NuisanceTypeId): ReactNode {
  const common = { width: 16, height: 16, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 2 } as const
  switch (id) {
    case NuisanceType.INSULT:
      return (
        <svg {...common}>
          <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/>
          <line x1="9" y1="9" x2="15" y2="15"/>
          <line x1="15" y1="9" x2="9" y2="15"/>
        </svg>
      )
    case NuisanceType.ENTERTAINMENT:
      return (
        <svg {...common}>
          <circle cx="12" cy="12" r="10"/>
          <path d="M8 14s1.5 2 4 2 4-2 4-2"/>
          <line x1="9" y1="9" x2="9.01" y2="9"/>
          <line x1="15" y1="9" x2="15.01" y2="9"/>
        </svg>
      )
    case NuisanceType.SILENCE:
      return (
        <svg {...common}>
          <line x1="1" y1="1" x2="23" y2="23"/>
          <path d="M9 9v3a3 3 0 0 0 5.12 2.12M15 9.34V4a3 3 0 0 0-5.94-.6"/>
          <path d="M17 16.95A7 7 0 0 1 5 12v-2m14 0v2a7 7 0 0 1-.11 1.23"/>
          <line x1="12" y1="19" x2="12" y2="23"/>
          <line x1="8" y1="23" x2="16" y2="23"/>
        </svg>
      )
    case NuisanceType.EMERGENCY_TEST:
      return (
        <svg {...common}>
          <path d="M22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.5 19.5 0 0 1-6-6 19.79 19.79 0 0 1-3.07-8.67A2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72c.127.96.361 1.903.7 2.81a2 2 0 0 1-.45 2.11L8.09 9.91a16 16 0 0 0 6 6l1.27-1.27a2 2 0 0 1 2.11-.45c.907.34 1.85.573 2.81.7A2 2 0 0 1 22 16.92z"/>
          <path d="M14.05 2a9 9 0 0 1 8 7.94"/>
          <path d="M14.05 6A5 5 0 0 1 18 10"/>
        </svg>
      )
    default:
      return null
  }
}

function ControlButton({ active, onClick, label, icon }: {
  active: boolean
  onClick: () => void
  label: string
  icon: ReactNode
}) {
  return (
    <button
      onClick={onClick}
      className={`flex flex-col items-center gap-1 p-2.5 rounded-xl transition-all duration-150 ${
        active
          ? 'bg-accent/15 text-accent border border-accent/30'
          : 'bg-bg-surface-2 hover:bg-bg-surface-3 text-text-secondary border border-border'
      }`}
    >
      {icon}
      <span className="text-[10px] font-medium">{label}</span>
    </button>
  )
}
