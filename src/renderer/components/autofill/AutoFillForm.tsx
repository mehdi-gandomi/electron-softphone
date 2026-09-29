import { useState, useEffect, useMemo } from 'react'
import { useCallStore } from '../../stores/callStore'
import { useI18n } from '../../lib/i18n'
import type { AppSettings, CallInfo } from '../../../shared/types'

function looksLikeIpv4(value: string): boolean {
  return /^\d{1,3}(?:\.\d{1,3}){3}$/.test(value.trim())
}

function displayNumber(value?: string): string {
  const raw = (value || '').trim()
  if (!raw || looksLikeIpv4(raw)) return ''
  return raw
}

function pickCurrentCall(
  incoming: CallInfo | null,
  calls: Map<string, CallInfo>,
  activeCallId: string | null
): CallInfo | undefined {
  if (incoming) return incoming
  if (activeCallId) {
    const active = calls.get(activeCallId)
    if (active && active.state !== 'ended') return active
  }
  return Array.from(calls.values())
    .filter((c) => c.state !== 'ended')
    .sort((a, b) => b.startTime - a.startTime)[0]
}

function extensionFromSettings(settings: AppSettings): string {
  const reserved = settings.userAccess?.reservedExtension?.extension || ''
  const selected = settings.userAccess?.selectedExtensionId || ''
  const selectedOk = selected && selected !== '__skipped__' ? selected : ''
  const accounts = settings.accounts || []
  const active = accounts.find((a) => a.id === settings.activeAccountId) || accounts[0]
  return (
    displayNumber(reserved) ||
    displayNumber(selectedOk) ||
    displayNumber(active?.displayName) ||
    displayNumber(active?.username) ||
    ''
  )
}

export function AutoFillForm() {
  const { t } = useI18n()
  const incomingCall = useCallStore((s) => s.incomingCall)
  const activeCallId = useCallStore((s) => s.activeCallId)
  const calls = useCallStore((s) => s.calls)
  const call = useMemo(
    () => pickCurrentCall(incomingCall, calls, activeCallId),
    [incomingCall, calls, activeCallId]
  )

  const [savedExtension, setSavedExtension] = useState('')
  const [formData, setFormData] = useState({
    callerId: '',
    extension: '',
    callerName: '',
    timestamp: '',
    department: '',
    reason: '',
    notes: '',
    priority: 'normal',
    status: 'new',
  })

  useEffect(() => {
    let cancelled = false
    window.api.settings.get().then((value) => {
      if (cancelled) return
      setSavedExtension(extensionFromSettings(value as AppSettings))
    })
    return () => {
      cancelled = true
    }
  }, [call?.id, call?.localNumber])

  useEffect(() => {
    setFormData((prev) => ({
      ...prev,
      callerId: displayNumber(call?.remoteNumber),
      callerName: displayNumber(call?.remoteName),
      extension: displayNumber(call?.localNumber) || savedExtension,
      timestamp: call ? new Date(call.startTime).toISOString() : prev.timestamp,
    }))
  }, [call, savedExtension])

  const updateField = (key: string, value: string) => {
    setFormData((prev) => ({ ...prev, [key]: value }))
  }

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    await window.api.api.sendWebhook('autofill_submit', formData as Record<string, unknown>)
  }

  const filled = Boolean(formData.callerId || formData.extension)

  return (
    <div className="flex flex-col h-full">
      <div className="flex items-center justify-between mb-4">
        <h1 className="text-lg font-semibold text-text">{t('autofill.title')}</h1>
        {filled && (
          <span className="text-xs text-success font-mono bg-success/10 px-2 py-1 rounded-lg">
            {t('autofill.autoFilled')}
          </span>
        )}
      </div>

      <form onSubmit={handleSubmit} className="flex-1 overflow-y-auto space-y-4">
        <Section title={t('autofill.callInfo')}>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-xs text-text-secondary mb-1.5">{t('autofill.callerId')}</label>
              <input
                type="text"
                value={formData.callerId}
                onChange={(e) => updateField('callerId', e.target.value)}
                className="input-field text-sm font-mono"
                placeholder={t('autofill.autoPlaceholder')}
              />
            </div>
            <div>
              <label className="block text-xs text-text-secondary mb-1.5">{t('autofill.extension')}</label>
              <input
                type="text"
                value={formData.extension}
                onChange={(e) => updateField('extension', e.target.value)}
                className="input-field text-sm font-mono"
                placeholder={t('autofill.autoPlaceholder')}
              />
            </div>
          </div>
          <div>
            <label className="block text-xs text-text-secondary mb-1.5">{t('autofill.callerName')}</label>
            <input
              type="text"
              value={formData.callerName}
              onChange={(e) => updateField('callerName', e.target.value)}
              className="input-field text-sm"
              placeholder={t('autofill.autoPlaceholder')}
            />
          </div>
          <div>
            <label className="block text-xs text-text-secondary mb-1.5">{t('autofill.timestamp')}</label>
            <input
              type="text"
              value={formData.timestamp ? new Date(formData.timestamp).toLocaleString() : ''}
              onChange={(e) => updateField('timestamp', e.target.value)}
              className="input-field text-sm font-mono"
              placeholder={t('autofill.autoPlaceholder')}
            />
          </div>
        </Section>

        <Section title={t('autofill.ticketDetails')}>
          <div>
            <label className="block text-xs text-text-secondary mb-1.5">{t('autofill.department')}</label>
            <select
              value={formData.department}
              onChange={(e) => updateField('department', e.target.value)}
              className="input-field text-sm"
            >
              <option value="">{t('autofill.selectDepartment')}</option>
              <option value="sales">{t('autofill.dept.sales')}</option>
              <option value="support">{t('autofill.dept.support')}</option>
              <option value="billing">{t('autofill.dept.billing')}</option>
              <option value="technical">{t('autofill.dept.technical')}</option>
              <option value="hr">{t('autofill.dept.hr')}</option>
            </select>
          </div>
          <div>
            <label className="block text-xs text-text-secondary mb-1.5">{t('autofill.reason')}</label>
            <select
              value={formData.reason}
              onChange={(e) => updateField('reason', e.target.value)}
              className="input-field text-sm"
            >
              <option value="">{t('autofill.selectReason')}</option>
              <option value="inquiry">{t('autofill.reason.inquiry')}</option>
              <option value="complaint">{t('autofill.reason.complaint')}</option>
              <option value="support">{t('autofill.reason.support')}</option>
              <option value="followup">{t('autofill.reason.followup')}</option>
              <option value="other">{t('autofill.reason.other')}</option>
            </select>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-xs text-text-secondary mb-1.5">{t('autofill.priority')}</label>
              <select
                value={formData.priority}
                onChange={(e) => updateField('priority', e.target.value)}
                className="input-field text-sm"
              >
                <option value="low">{t('autofill.priority.low')}</option>
                <option value="normal">{t('autofill.priority.normal')}</option>
                <option value="high">{t('autofill.priority.high')}</option>
                <option value="urgent">{t('autofill.priority.urgent')}</option>
              </select>
            </div>
            <div>
              <label className="block text-xs text-text-secondary mb-1.5">{t('autofill.status')}</label>
              <select
                value={formData.status}
                onChange={(e) => updateField('status', e.target.value)}
                className="input-field text-sm"
              >
                <option value="new">{t('autofill.status.new')}</option>
                <option value="in-progress">{t('autofill.status.inProgress')}</option>
                <option value="resolved">{t('autofill.status.resolved')}</option>
                <option value="pending">{t('autofill.status.pending')}</option>
              </select>
            </div>
          </div>
          <div>
            <label className="block text-xs text-text-secondary mb-1.5">{t('autofill.notes')}</label>
            <textarea
              value={formData.notes}
              onChange={(e) => updateField('notes', e.target.value)}
              className="input-field text-sm h-24 resize-none"
              placeholder={t('autofill.notesPlaceholder')}
            />
          </div>
        </Section>

        <div className="flex gap-3 pb-6">
          <button type="button" onClick={() => window.history.back()} className="btn-ghost flex-1 text-sm">
            {t('autofill.cancel')}
          </button>
          <button type="submit" className="btn-primary flex-1 text-sm">
            {t('autofill.submit')}
          </button>
        </div>
      </form>
    </div>
  )
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div>
      <h3 className="text-xs font-semibold text-text-secondary uppercase tracking-wider mb-3">{title}</h3>
      <div className="p-4 bg-bg-surface rounded-xl border border-border space-y-4">
        {children}
      </div>
    </div>
  )
}
