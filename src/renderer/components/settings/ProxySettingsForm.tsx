import { useEffect, useState } from 'react'
import { useI18n } from '../../lib/i18n'
import type { ProxyScheme, ProxySettings } from '../../../shared/types'

const SCHEMES: ProxyScheme[] = ['http', 'https', 'socks4', 'socks5']

interface ProxySettingsFormProps {
  initial: ProxySettings
  onSave: (value: ProxySettings) => Promise<void> | void
  saveLabel?: string
}

/** Reusable manual-proxy editor used from Settings and the offline clock gate. */
export function ProxySettingsForm({ initial, onSave, saveLabel }: ProxySettingsFormProps) {
  const { t, isRtl } = useI18n()
  const [draft, setDraft] = useState<ProxySettings>(initial)
  const [saving, setSaving] = useState(false)
  const [saved, setSaved] = useState(false)

  useEffect(() => {
    setDraft(initial)
    setSaved(false)
  }, [initial])

  const patch = (updates: Partial<ProxySettings>) => {
    setDraft((prev) => ({ ...prev, ...updates }))
    setSaved(false)
  }

  const handleSave = async () => {
    setSaving(true)
    try {
      await onSave(draft)
      setSaved(true)
    } finally {
      setSaving(false)
    }
  }

  const invalid = draft.enabled && (!draft.host.trim() || !(Number(draft.port) > 0))

  return (
    <div className="space-y-3" dir={isRtl ? 'rtl' : 'ltr'}>
      <p className="text-xs text-text-muted leading-relaxed">{t('proxy.help')}</p>

      <label className="flex items-center justify-between gap-3 text-sm text-text">
        <span>{t('proxy.enable')}</span>
        <button
          type="button"
          role="switch"
          aria-checked={draft.enabled}
          onClick={() => patch({ enabled: !draft.enabled })}
          className={`relative h-6 w-11 shrink-0 rounded-full transition-colors ${
            draft.enabled ? 'bg-accent' : 'bg-border'
          }`}
        >
          <span
            className={`absolute top-0.5 h-5 w-5 rounded-full bg-white transition-all ${
              draft.enabled ? (isRtl ? 'left-0.5' : 'right-0.5') : isRtl ? 'right-0.5' : 'left-0.5'
            }`}
          />
        </button>
      </label>

      {draft.enabled && (
        <div className="space-y-3">
          <div className="grid grid-cols-3 gap-2">
            <label className="col-span-1 block">
              <span className="text-[11px] text-text-muted">{t('proxy.scheme')}</span>
              <select
                value={draft.scheme}
                onChange={(e) => patch({ scheme: e.target.value as ProxyScheme })}
                className="input-field mt-1 w-full text-sm"
              >
                {SCHEMES.map((scheme) => (
                  <option key={scheme} value={scheme}>
                    {scheme}
                  </option>
                ))}
              </select>
            </label>
            <label className="col-span-2 block">
              <span className="text-[11px] text-text-muted">{t('proxy.host')}</span>
              <input
                type="text"
                dir="ltr"
                value={draft.host}
                onChange={(e) => patch({ host: e.target.value })}
                placeholder="127.0.0.1"
                className="input-field mt-1 w-full text-sm font-mono"
              />
            </label>
          </div>

          <label className="block">
            <span className="text-[11px] text-text-muted">{t('proxy.port')}</span>
            <input
              type="number"
              dir="ltr"
              min={1}
              max={65535}
              value={draft.port || ''}
              onChange={(e) => patch({ port: Number(e.target.value) || 0 })}
              placeholder="12334"
              className="input-field mt-1 w-full text-sm font-mono"
            />
          </label>

          <label className="block">
            <span className="text-[11px] text-text-muted">{t('proxy.bypass')}</span>
            <textarea
              dir="ltr"
              rows={2}
              value={draft.bypass}
              onChange={(e) => patch({ bypass: e.target.value })}
              placeholder="*.local;192.168.0.0/16"
              className="input-field mt-1 w-full text-sm font-mono resize-none"
            />
            <span className="text-[10px] text-text-muted">{t('proxy.bypassHelp')}</span>
          </label>

          <label className="flex items-center gap-2 text-xs text-text-secondary">
            <input
              type="checkbox"
              checked={draft.bypassLocal}
              onChange={(e) => patch({ bypassLocal: e.target.checked })}
              className="h-4 w-4 accent-accent"
            />
            <span>{t('proxy.bypassLocal')}</span>
          </label>

          {invalid && (
            <p className="text-[11px] text-error">{t('proxy.invalid')}</p>
          )}
        </div>
      )}

      <div className="flex items-center gap-2">
        <button
          type="button"
          onClick={() => void handleSave()}
          disabled={saving || (draft.enabled && invalid)}
          className="btn-primary text-sm py-2 px-4 disabled:opacity-60"
        >
          {saving ? t('proxy.saving') : saveLabel || t('proxy.save')}
        </button>
        {saved && !saving && (
          <span className="text-xs text-success">{t('proxy.saved')}</span>
        )}
      </div>
    </div>
  )
}
