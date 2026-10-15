import { app } from 'electron'
import { normalizeNationalCode } from '../shared/nationalCode'
import { postCallEvent, postDndEvent } from './remoteApi'
import { getSettings } from './store'

export function currentAppVersion(): string {
  try {
    return app.getVersion()
  } catch {
    return ''
  }
}

function operatorIdentity(): { nationalCode: string; extension?: string } | null {
  const access = getSettings().userAccess
  const nationalCode = normalizeNationalCode(access?.profile?.nationalCode || '')
  if (!/^\d{10}$/.test(nationalCode)) return null
  const extension = String(access?.reservedExtension?.extension || '').trim()
  return {
    nationalCode,
    extension: extension || undefined,
  }
}

export async function reportCallEvent(
  event: 'incoming' | 'answered' | 'unanswered' | 'rejected',
  call: { callId?: string; issabelId?: string; mobile?: string; durationSeconds?: number }
): Promise<void> {
  const who = operatorIdentity()
  const callId = String(call.callId || '').trim()
  if (!who || !callId) return
  try {
    await postCallEvent({
      nationalCode: who.nationalCode,
      extension: who.extension,
      event,
      callId,
      issabelId: call.issabelId,
      mobile: call.mobile,
      durationSeconds: call.durationSeconds,
    })
  } catch {
    // Call metrics must not affect the live call.
  }
}

export async function reportEndedCall(data: {
  callId?: string
  direction?: string
  result?: string
  silent?: boolean
  issabelId?: string
  remoteNumber?: string
  duration?: number
}): Promise<void> {
  if (data.direction !== 'inbound') return
  const call = {
    callId: data.callId,
    issabelId: data.issabelId,
    mobile: data.remoteNumber,
    durationSeconds: Number.isFinite(data.duration) ? Math.max(0, Number(data.duration)) : undefined,
  }
  if (data.silent && data.result === 'rejected') {
    await reportCallEvent('incoming', { ...call, durationSeconds: undefined })
    await reportCallEvent('rejected', call)
    return
  }
  if (data.result === 'missed') {
    await reportCallEvent('unanswered', call)
    return
  }
  if (data.result === 'rejected') {
    await reportCallEvent('rejected', call)
    return
  }
  if (data.result === 'answered') {
    await reportCallEvent('answered', call)
  }
}

export async function reportDnd(action: 'start' | 'end'): Promise<void> {
  const who = operatorIdentity()
  if (!who) return
  try {
    await postDndEvent({
      nationalCode: who.nationalCode,
      extension: who.extension,
      action,
    })
  } catch {
    // DND logging must not block the toggle.
  }
}
