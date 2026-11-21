import { useEffect, useCallback, useRef, useState } from 'react'
import { motion } from 'framer-motion'
import { useCallStore } from '../../stores/callStore'
import { useBlacklistStore } from '../../stores/blacklistStore'
import { useI18n } from '../../lib/i18n'
import { applyOutputSink, normalizeDeviceId } from '../../lib/audioDevices'

function hasEstablishedCall(incomingId?: string) {
  return Array.from(useCallStore.getState().calls.values()).some(
    (c) =>
      c.id !== incomingId &&
      (c.state === 'active' ||
        c.state === 'holding' ||
        c.state === 'outgoing' ||
        c.state === 'ringing' ||
        c.state === 'connecting')
  )
}

export function IncomingCall() {
  const { t, isRtl } = useI18n()
  const incomingCall = useCallStore((s) => s.incomingCall)
  const setIncomingCall = useCallStore((s) => s.setIncomingCall)
  const calls = useCallStore((s) => s.calls)
  const waitingOnActiveCall = Boolean(
    incomingCall &&
      Array.from(calls.values()).some(
        (c) =>
          c.id !== incomingCall.id &&
          (c.state === 'active' ||
            c.state === 'holding' ||
            c.state === 'outgoing' ||
            c.state === 'ringing' ||
            c.state === 'connecting')
      )
  )
  const ringCtxRef = useRef<AudioContext | null>(null)
  const ringTimerRef = useRef<ReturnType<typeof setInterval> | null>(null)
  const audioRef = useRef<HTMLAudioElement | null>(null)
  const blobUrlRef = useRef<string | null>(null)
  // Bumped on every stop so in-flight async startRingtone cannot resume after the popup closes
  const ringGenRef = useRef(0)
  const [showBlacklist, setShowBlacklist] = useState(false)
  const [blacklistReason, setBlacklistReason] = useState('')
  const [blacklistError, setBlacklistError] = useState('')
  const [blacklistBusy, setBlacklistBusy] = useState(false)
  // Keep the auto-reject timeout readable without re-running the ringtone effect
  const blacklistOpenRef = useRef(false)
  blacklistOpenRef.current = showBlacklist
  const hasCallerNumber = Boolean(incomingCall?.remoteNumber?.trim())
  const alreadyBlacklisted = useBlacklistStore((s) =>
    hasCallerNumber ? s.has(incomingCall?.remoteNumber) : false
  )

  const stopRingtone = useCallback(() => {
    ringGenRef.current += 1
    if (ringTimerRef.current) {
      clearInterval(ringTimerRef.current)
      ringTimerRef.current = null
    }
    if (ringCtxRef.current) {
      ringCtxRef.current.close().catch(() => {})
      ringCtxRef.current = null
    }
    if (audioRef.current) {
      audioRef.current.pause()
      audioRef.current.src = ''
      audioRef.current = null
    }
    if (blobUrlRef.current) {
      URL.revokeObjectURL(blobUrlRef.current)
      blobUrlRef.current = null
    }
  }, [])

  const startClassicBeep = useCallback(async (volume: number, outputDevice = '', gen?: number) => {
    if (gen !== undefined && ringGenRef.current !== gen) return
    const ctx = new AudioContext()
    ringCtxRef.current = ctx
    await applyOutputSink(ctx, outputDevice)
    if (ringCtxRef.current !== ctx) return
    if (gen !== undefined && ringGenRef.current !== gen) {
      ctx.close().catch(() => {})
      if (ringCtxRef.current === ctx) ringCtxRef.current = null
      return
    }
    const gainLevel = Math.max(0.05, Math.min(1, volume)) * 0.2

    const beep = () => {
      if (!ringCtxRef.current) return
      const osc = ctx.createOscillator()
      const gain = ctx.createGain()
      osc.type = 'sine'
      osc.frequency.value = 440
      gain.gain.value = gainLevel
      osc.connect(gain)
      gain.connect(ctx.destination)
      const t = ctx.currentTime
      gain.gain.setValueAtTime(gainLevel, t)
      gain.gain.exponentialRampToValueAtTime(0.001, t + 0.4)
      osc.start(t)
      osc.stop(t + 0.4)

      setTimeout(() => {
        if (!ringCtxRef.current) return
        const osc2 = ctx.createOscillator()
        const gain2 = ctx.createGain()
        osc2.frequency.value = 480
        gain2.gain.value = gainLevel
        osc2.connect(gain2)
        gain2.connect(ctx.destination)
        const t2 = ctx.currentTime
        gain2.gain.setValueAtTime(gainLevel, t2)
        gain2.gain.exponentialRampToValueAtTime(0.001, t2 + 0.4)
        osc2.start(t2)
        osc2.stop(t2 + 0.4)
      }, 450)
    }

    beep()
    ringTimerRef.current = setInterval(beep, 2000)
  }, [])

  const startFileRingtone = useCallback(async (
    dataUrl: string,
    volume: number,
    outputDevice = '',
    gen?: number
  ) => {
    if (gen !== undefined && ringGenRef.current !== gen) return
    const audio = new Audio(dataUrl)
    audio.loop = true
    audio.volume = Math.max(0, Math.min(1, volume))
    audioRef.current = audio
    try {
      await applyOutputSink(audio, outputDevice)
      if (gen !== undefined && ringGenRef.current !== gen) {
        audio.pause()
        if (audioRef.current === audio) audioRef.current = null
        return
      }
      await audio.play()
      if (gen !== undefined && ringGenRef.current !== gen) {
        audio.pause()
        audio.src = ''
        if (audioRef.current === audio) audioRef.current = null
      }
    } catch {
      // Autoplay / decode failure — fall back to classic
      if (gen !== undefined && ringGenRef.current !== gen) return
      stopRingtone()
      const nextGen = ringGenRef.current
      await startClassicBeep(volume, outputDevice, nextGen)
    }
  }, [startClassicBeep, stopRingtone])

  const startRingtone = useCallback(async () => {
    stopRingtone()
    const gen = ringGenRef.current
    const alive = () => ringGenRef.current === gen
    try {
      const settings = (await window.api.settings.get()) as {
        ringtonePreset?: string
        ringtonePath?: string
        ringtoneVolume?: number
        outputDevice?: string
      }
      if (!alive()) return
      const volume = typeof settings.ringtoneVolume === 'number' ? settings.ringtoneVolume : 0.7
      const preset = settings.ringtonePreset || 'classic'
      const customPath = settings.ringtonePath || ''
      const outputDevice = normalizeDeviceId(settings.outputDevice)

      if (preset === 'classic') {
        await startClassicBeep(volume, outputDevice, gen)
        return
      }

      const filePath = await window.api.ringtone.resolve(preset, customPath)
      if (!alive()) return
      if (!filePath) {
        await startClassicBeep(volume, outputDevice, gen)
        return
      }

      const result = await window.api.ringtone.readDataUrl(filePath)
      if (!alive()) return
      if (!result.success || !result.dataUrl) {
        await startClassicBeep(volume, outputDevice, gen)
        return
      }
      await startFileRingtone(result.dataUrl, volume, outputDevice, gen)
    } catch {
      if (!alive()) return
      await startClassicBeep(0.7, '', gen)
    }
  }, [startClassicBeep, startFileRingtone, stopRingtone])

  const answeringRef = useRef(false)

  useEffect(() => {
    // Reset the blacklist prompt for every new call
    setShowBlacklist(false)
    setBlacklistReason('')
    setBlacklistError('')
    setBlacklistBusy(false)
  }, [incomingCall?.id])

  useEffect(() => {
    if (!incomingCall || waitingOnActiveCall) {
      stopRingtone()
      return
    }
    answeringRef.current = false
    void startRingtone()
    const callId = incomingCall.id
    const timer = setTimeout(() => {
      if (answeringRef.current) return
      // Don't drop the call under the operator while they are writing a reason
      if (blacklistOpenRef.current) return
      const current = useCallStore.getState().incomingCall
      if (!current || current.id !== callId) return
      if (hasEstablishedCall(callId)) return
      void handleReject()
    }, 30000)
    return () => {
      clearTimeout(timer)
      stopRingtone()
    }
  }, [incomingCall?.id, waitingOnActiveCall])

  const handleAnswer = useCallback(async () => {
    if (!incomingCall) return
    answeringRef.current = true
    const id = incomingCall.id
    stopRingtone()
    const result = await window.api.sip.answerCall(id)
    if (!result?.success) {
      answeringRef.current = false
      console.error('answerCall failed', result)
      return
    }
    // Keep the incoming overlay until call-state becomes active so ActiveCall is already live.
  }, [incomingCall, stopRingtone])

  const handleReject = useCallback(async () => {
    if (!incomingCall || answeringRef.current) return
    stopRingtone()
    await window.api.sip.hangupCall(incomingCall.id)
    setIncomingCall(null)
  }, [incomingCall, setIncomingCall, stopRingtone])

  const handleBlacklistSubmit = useCallback(async () => {
    if (!incomingCall?.remoteNumber?.trim()) return
    setBlacklistBusy(true)
    setBlacklistError('')
    const error = await useBlacklistStore.getState().add({
      number: incomingCall.remoteNumber,
      rawNumber: incomingCall.remoteNumber,
      name: incomingCall.remoteName,
      reason: blacklistReason.trim(),
      callId: incomingCall.id,
      issabelId: incomingCall.issabelId,
      source: 'incoming',
    })
    if (error) {
      setBlacklistError(error)
      setBlacklistBusy(false)
      return
    }
    // Number is blocked first, then the live call is declined (603)
    setBlacklistBusy(false)
    setShowBlacklist(false)
    await handleReject()
  }, [blacklistReason, handleReject, incomingCall])

  if (!incomingCall || waitingOnActiveCall) return null

  const callerLabel = hasCallerNumber
    ? incomingCall.remoteNumber
    : t('incoming.noNumber')
  const displayName = incomingCall.remoteName?.trim() || ''
  const showDisplayName =
    Boolean(displayName) &&
    displayName !== incomingCall.remoteNumber &&
    (hasCallerNumber || displayName.toLowerCase() !== 'anonymous')

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center backdrop-blur-md animate-fade-in p-3"
      style={{ backgroundColor: 'var(--overlay-backdrop-strong)' }}
      dir={isRtl ? 'rtl' : 'ltr'}
    >
      <motion.div
        className="w-[380px] max-w-[92vw] bg-bg-surface emergency-panel rounded-3xl p-6 shadow-2xl"
        initial={{ y: 16, opacity: 0, scale: 0.98 }}
        animate={{ y: 0, opacity: 1, scale: [1, 1.008, 1] }}
        transition={{
          y: { duration: 0.25, ease: 'easeOut' },
          opacity: { duration: 0.25 },
          scale: { duration: 1.2, repeat: Infinity, ease: 'easeInOut' },
        }}
      >
        <div className="flex items-center justify-between text-[10px] text-text-muted mb-3">
          <span>{t('incoming.channel')}</span>
          <span className="text-accent font-semibold tracking-wide">{t('incoming.title')}</span>
        </div>

        <div className="text-center mb-1">
          <p
            className={`text-3xl font-bold tracking-wide leading-tight ${
              hasCallerNumber ? 'text-text' : 'text-text-secondary'
            }`}
            dir={hasCallerNumber ? 'ltr' : undefined}
          >
            {callerLabel}
          </p>
          {showDisplayName && (
            <p className="text-sm text-text-secondary mt-1">{displayName}</p>
          )}
          <p className="text-xs text-text-muted mt-2">
            {t('incoming.identified', { ext: incomingCall.localNumber || '—' })}
          </p>
          {/* TEMP: show Issabel X-UniqueID on the incoming popup for verification.
              Remove this block (and its comment) once done. */}
          {incomingCall.issabelId && (
            <p className="text-xs text-accent mt-2 font-mono" dir="ltr">
              Issabel ID: {incomingCall.issabelId}
            </p>
          )}
        </div>

        {showBlacklist ? (
          <div className="mt-6 space-y-2">
            <label className="block text-xs text-text-secondary">{t('incoming.blacklist.reason')}</label>
            <textarea
              value={blacklistReason}
              onChange={(e) => setBlacklistReason(e.target.value)}
              rows={3}
              maxLength={500}
              autoFocus
              className="input-field text-sm resize-none"
              placeholder={t('incoming.blacklist.reasonPlaceholder')}
            />
            {blacklistError && (
              <p className="text-[11px] text-error">{blacklistError}</p>
            )}
            <div className="flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setShowBlacklist(false)}
                className="px-3 py-1.5 rounded-lg text-xs text-text-secondary hover:text-text transition-colors"
              >
                {t('incoming.blacklist.cancel')}
              </button>
              <button
                type="button"
                onClick={() => void handleBlacklistSubmit()}
                disabled={blacklistBusy}
                className="px-3 py-1.5 rounded-lg text-xs font-medium bg-danger text-text-inverse hover:bg-danger-hover disabled:opacity-60 transition-colors"
              >
                {blacklistBusy ? t('incoming.blacklist.saving') : t('incoming.blacklist.confirm')}
              </button>
            </div>
          </div>
        ) : (
          <>
            <div className="flex items-center justify-center gap-8 mt-8 mb-2">
              <div className="flex flex-col items-center gap-2">
                <button
                  onClick={handleAnswer}
                  className="w-[4.5rem] h-[4.5rem] rounded-full bg-success hover:bg-success-hover flex items-center justify-center transition-all duration-200 glow-success active:scale-90"
                  aria-label={t('incoming.answer')}
                >
                  <svg width="28" height="28" viewBox="0 0 24 24" fill="currentColor" className="text-text-inverse">
                    <path d="M22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.5 19.5 0 0 1-6-6 19.79 19.79 0 0 1-3.07-8.67A2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72c.127.96.361 1.903.7 2.81a2 2 0 0 1-.45 2.11L8.09 9.91a16 16 0 0 0 6 6l1.27-1.27a2 2 0 0 1 2.11-.45c.907.339 1.85.573 2.81.7A2 2 0 0 1 22 16.92z"/>
                  </svg>
                </button>
                <span className="text-xs font-medium text-success">{t('incoming.answer')}</span>
              </div>

              <div className="flex flex-col items-center gap-2">
                <button
                  onClick={handleReject}
                  className="w-[4.5rem] h-[4.5rem] rounded-full bg-danger hover:bg-danger-hover flex items-center justify-center transition-all duration-200 glow-error active:scale-90"
                  aria-label={t('incoming.reject')}
                >
                  <svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" className="text-text-inverse">
                    <path d="M10.68 13.31a16 16 0 0 0 6 6l1.27-1.27a2 2 0 0 1 2.11-.45c.907.339 1.85.573 2.81.7A2 2 0 0 1 24 20.92v3a2 2 0 0 1-8.63-3.07"/>
                    <line x1="1" y1="1" x2="23" y2="23" />
                  </svg>
                </button>
                <span className="text-xs font-medium text-error">{t('incoming.reject')}</span>
              </div>
            </div>

            {hasCallerNumber && !alreadyBlacklisted && (
              <div className="flex justify-center mt-1">
                <button
                  type="button"
                  onClick={() => setShowBlacklist(true)}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium text-error border border-error/40 hover:bg-error/10 transition-colors"
                >
                  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
                    <circle cx="12" cy="12" r="10" />
                    <line x1="4.93" y1="4.93" x2="19.07" y2="19.07" />
                  </svg>
                  {t('incoming.blacklist')}
                </button>
              </div>
            )}
            {hasCallerNumber && alreadyBlacklisted && (
              <p className="text-center text-[11px] text-error mt-3">{t('incoming.blacklist.badge')}</p>
            )}
          </>
        )}
      </motion.div>
    </div>
  )
}
