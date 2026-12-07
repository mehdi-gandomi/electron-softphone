import { ipcMain, BrowserWindow, shell } from 'electron'
import { SipEngine } from './sip/engine'
import { applyProxySettings } from './proxy'
import { sipLogBuffer, sipLogEvents, addLog, formatSipLogEntry } from './sip/transport'
import {
  getSettings,
  getSettingsForRenderer,
  setSetting,
  getActiveAccount,
  addAccount,
  updateAccount,
  removeAccount,
  setActiveAccount,
  resetToBuildDefaults,
  markDeveloperOverrides,
  clearLoginSessionCache,
} from './store'
import type { SipAccount, CallInfo, ScreenPopParam, ScreenPopParamSource, BlacklistAddInput } from '../shared/types'
import https from 'https'
import http from 'http'
import {
  writeClipboard,
  saveLogToFile,
  openLogsFolder,
  listRingtones,
  pickAndImportRingtone,
  ringtoneToDataUrl,
  ensureDefaultRingtones,
  resolveRingtonePath,
  getTodayLogPath,
  readDecryptedSipLog,
} from './ringtone'
import {
  getDefaultRecordingDir,
  pickRecordingFolder,
  openRecordingFolder,
  revealRecordingFile,
  recordingToDataUrl,
  ensureRecordingDir,
} from './recording'
import {
  addCallHistoryRecord,
  clearCallHistory,
  getCallHistory,
  mergeCallHistory,
  removeCallHistoryRecord,
  setCallHistory,
} from './callHistory'
import { postAuthLogin, postShiftInfo, getExtensionsStatus, postReserveExtension, postLogoutExtension } from './remoteApi'
import {
  addBlacklistEntry,
  attachBlacklistNotify,
  blacklistExists,
  clearBlacklist,
  flushPendingBlacklistReleases,
  getBlacklist,
  recordBlacklistHit,
  removeBlacklistEntry,
  resyncBlacklistEntry,
} from './blacklist'
import { currentAppVersion, reportCallEvent, reportDnd, reportEndedCall, syncOperatorAppVersion } from './operatorMetrics'
import { fetchEmdadServerTime } from './clockCheck'
import {
  syncSocketServerFromSettings,
  emitIncomingCall,
  emitCallAnswered,
  emitCallEnded,
  getSocketServerStatus,
  installTlsCertificateToWindows,
  isTlsCertificateTrusted,
  emitNuisanceReport,
  emitOperatorInfo,
  setSocketEndCallHandler,
} from './socketServer'
import {
  enableFirefoxEnterpriseRoots,
  isFirefoxEnterpriseRootsConfigured,
  restartFirefox,
} from './firefoxEnterpriseRoots'
import {
  enableLocalNetworkAccess,
  isLocalNetworkAccessConfigured,
  restartChrome,
  restartEdge,
} from './browserLocalNetworkAccess'
import {
  getUpdaterStatus,
  initUpdater,
  checkForAppUpdate,
  downloadAppUpdate,
  installAppUpdate,
  openReleasePage,
} from './updater'
import { getBuildDeveloperKey } from '../shared/buildConfig'
import { getBootTracePath, openBootTraceFile, readBootTraceTail } from './bootTrace'

let sipEngine: SipEngine | null = null
let mainWindow: BrowserWindow | null = null
let developerSessionUnlocked = false

/**
 * Real-time SIP log streaming (Settings → Debug → "Real-time log").
 * When true, every `addLog()` call in the SIP transport is pushed straight to
 * the renderer over `sip:log-entry`, instead of the renderer polling
 * `sip:get-log` on a timer. Only ever enabled while developer-unlocked.
 */
let realtimeLogEnabled = false
let realtimeLogForwarderInstalled = false

/** Fake calls created from Debug → Emulate (no real SIP dialog). */
const mockCalls = new Map<string, CallInfo>()

const INTEGRATION_KEYS = new Set(['apiIntegration', 'screenPop', 'socketServer'])

function denyUnlessDeveloper(): { success: false; error: string } | null {
  if (developerSessionUnlocked) return null
  return { success: false, error: 'developer-unlock-required' }
}

export function initIpc(win: BrowserWindow) {
  mainWindow = win
  initUpdater(win)
  setSocketEndCallHandler(endCallsForPayload)
  attachBlacklistNotify((entries) => {
    if (!mainWindow || mainWindow.isDestroyed()) return
    mainWindow.webContents.send('blacklist:changed', entries)
  })

  // Un-blocks made while the API was down: retry the stored release log once per start.
  setTimeout(() => {
    void flushPendingBlacklistReleases()
  }, 8000)

  if (!realtimeLogForwarderInstalled) {
    realtimeLogForwarderInstalled = true
    sipLogEvents.on('entry', (entry) => {
      if (!realtimeLogEnabled) return
      if (!mainWindow || mainWindow.isDestroyed()) return
      mainWindow.webContents.send('sip:log-entry', entry)
    })
  }

  ipcMain.handle('updater:status', () => getUpdaterStatus())
  ipcMain.handle('updater:check', () => checkForAppUpdate())
  ipcMain.handle('updater:download', () => downloadAppUpdate())
  ipcMain.handle('updater:install', () => installAppUpdate())
  ipcMain.handle('updater:open-release', () => openReleasePage())

  // Settings
  ipcMain.handle('settings:get', () => getSettingsForRenderer(developerSessionUnlocked))

  ipcMain.handle('settings:set', async (_e, key: string, value: unknown) => {
    if (key === 'recordingPath' && !developerSessionUnlocked) {
      return false
    }
    if (key === 'audioJitterBuffer' && (!developerSessionUnlocked || typeof value !== 'boolean')) {
      return false
    }
    setSetting(key as never, value as never)
    if (key === 'proxy') {
      await applyProxySettings(value as never)
    }
    if (INTEGRATION_KEYS.has(key) && developerSessionUnlocked) {
      markDeveloperOverrides()
    }
    if (key === 'socketServer') {
      await syncSocketServerFromSettings()
    }
    if (key === 'dndEnabled') {
      void reportDnd(value ? 'start' : 'end')
    }
    if (key === 'userAccess') {
      void syncOperatorAppVersion()
    }
    return true
  })

  ipcMain.handle('settings:unlockDeveloper', (_e, key: string) => {
    const expected = getBuildDeveloperKey()
    if (typeof key === 'string' && key.length > 0 && key === expected) {
      developerSessionUnlocked = true
      return { success: true }
    }
    return { success: false }
  })

  ipcMain.handle('settings:lockDeveloper', () => {
    developerSessionUnlocked = false
    realtimeLogEnabled = false
    return true
  })

  ipcMain.handle('settings:isDeveloperUnlocked', () => developerSessionUnlocked)

  ipcMain.handle('settings:resetBuildDefaults', async () => {
    resetToBuildDefaults()
    await syncSocketServerFromSettings()
    return getSettingsForRenderer(developerSessionUnlocked)
  })

  void getSettings()
  void syncSocketServerFromSettings()
  if (getSettings().dndEnabled) {
    void reportDnd('start')
  }

  // Accounts
  ipcMain.handle('accounts:list', () => getSettings().accounts)

  ipcMain.handle('accounts:add', (_e, account: SipAccount) => {
    if (account.origin !== 'login' && !developerSessionUnlocked) return false
    addAccount({
      ...account,
      origin: account.origin === 'login' ? 'login' : 'manual',
    })
    // Auto-activate first / newly added account if none active
    const settings = getSettings()
    if (!settings.activeAccountId) {
      setActiveAccount(account.id)
    }
    return true
  })

  ipcMain.handle('accounts:update', (_e, id: string, updates: Partial<SipAccount>) => {
    updateAccount(id, updates)
    return true
  })

  ipcMain.handle('accounts:remove', async (_e, id: string) => {
    const denied = denyUnlessDeveloper()
    if (denied) return denied
    const settings = getSettings()
    if (!settings.accounts.some((account) => account.id === id)) return { success: false }
    const wasActive = settings.activeAccountId === id || getActiveAccount()?.id === id
    if (wasActive && sipEngine) {
      try {
        await sipEngine.unregister()
      } catch {}
      try {
        await sipEngine.stop()
      } catch {}
      sipEngine = null
    }
    const removed = removeAccount(id)
    if (wasActive) {
      setActiveAccount('')
      setSetting('activeAccountId', '')
    }
    return { success: removed }
  })

  ipcMain.handle('accounts:setActive', (_e, id: string) => {
    setActiveAccount(id)
    return true
  })

  // SIP Engine
  ipcMain.handle('sip:start', async () => {
    try {
      const account = getActiveAccount()
      if (!account) {
        return { success: false, error: 'No account configured' }
      }

      if (!sipEngine) {
        sipEngine = new SipEngine()
        setupSipCallbacks(sipEngine, win)
      }

      if (sipEngine.isRegistered()) {
        win.webContents.send('sip:registration-status', { status: 'registered', expires: 0 })
        for (const call of sipEngine.getActiveCalls()) {
          if (call.state === 'incoming') {
            win.webContents.send('sip:incoming-call', call)
          } else {
            win.webContents.send('sip:call-state', { callId: call.id, state: call.state, call })
          }
        }
        return { success: true }
      }

      await sipEngine.configure(account)
      await sipEngine.start()
      await sipEngine.register()
      return { success: true }
    } catch (err: unknown) {
      const error = err instanceof Error ? err.message : String(err)
      return { success: false, error }
    }
  })

  ipcMain.handle('sip:stop', async () => {
    if (sipEngine) {
      await sipEngine.stop()
      sipEngine = null
    }
    return { success: true }
  })

  ipcMain.handle('sip:configure', async (_e, account: SipAccount) => {
    try {
      if (!sipEngine) {
        sipEngine = new SipEngine()
        setupSipCallbacks(sipEngine, win)
      }
      await sipEngine.configure(account)
      return { success: true }
    } catch (err: unknown) {
      return { success: false, error: err instanceof Error ? err.message : String(err) }
    }
  })

  ipcMain.handle('sip:register', async () => {
    try {
      if (!sipEngine) {
        const account = getActiveAccount()
        if (!account) return { success: false, error: 'No account configured' }
        sipEngine = new SipEngine()
        setupSipCallbacks(sipEngine, win)
        await sipEngine.configure(account)
        await sipEngine.start()
      }
      await sipEngine.register()
      return { success: true }
    } catch (err: unknown) {
      return { success: false, error: err instanceof Error ? err.message : String(err) }
    }
  })

  ipcMain.handle('sip:unregister', async () => {
    try {
      if (sipEngine) {
        await sipEngine.unregister()
      }
      return { success: true }
    } catch (err: unknown) {
      return { success: false, error: err instanceof Error ? err.message : String(err) }
    }
  })

  // Calls
  ipcMain.handle('sip:make-call', async (_e, number: string) => {
    if (!sipEngine) return { success: false, error: 'Engine not running' }
    try {
      const callId = await sipEngine.makeCall(number)
      return { success: true, callId }
    } catch (err: unknown) {
      return { success: false, error: err instanceof Error ? err.message : String(err) }
    }
  })

  ipcMain.handle('sip:answer-call', async (_e, callId: string) => {
    if (answerMockIncomingCall(callId)) {
      return { success: true }
    }
    if (!sipEngine) return { success: false, error: 'Engine not running' }
    try {
      await sipEngine.answerCall(callId)
      return { success: true }
    } catch (err: unknown) {
      return { success: false, error: err instanceof Error ? err.message : String(err) }
    }
  })

  ipcMain.handle('sip:hangup-call', async (_e, callId: string) => {
    if (hangupMockCall(callId)) {
      return { success: true }
    }
    if (!sipEngine) return { success: false }
    await sipEngine.hangupCall(callId)
    return { success: true }
  })

  ipcMain.handle('sip:hold-call', async (_e, callId: string) => {
    if (!sipEngine) return { success: false }
    await sipEngine.holdCall(callId)
    return { success: true }
  })

  ipcMain.handle('sip:unhold-call', async (_e, callId: string) => {
    if (!sipEngine) return { success: false }
    await sipEngine.unholdCall(callId)
    return { success: true }
  })

  ipcMain.handle('sip:transfer-call', async (_e, callId: string, target: string) => {
    if (!sipEngine) return { success: false }
    await sipEngine.transferCall(callId, target)
    return { success: true }
  })

  ipcMain.handle('sip:send-dtmf', async (_e, callId: string, digit: string) => {
    if (!sipEngine) return { success: false }
    await sipEngine.sendDtmf(callId, digit)
    return { success: true }
  })

  ipcMain.handle('sip:mute-call', async (_e, callId: string, muted: boolean) => {
    if (!sipEngine) return { success: false }
    await sipEngine.muteCall(callId, muted)
    return { success: true }
  })

  ipcMain.handle('sip:get-active-calls', () => {
    if (!sipEngine) return []
    return sipEngine.getActiveCalls()
  })

  ipcMain.handle('sip:get-call', (_e, callId: string) => {
    if (!sipEngine) return null
    return sipEngine.getCall(callId)
  })

  // Webhook / API integration
  ipcMain.handle('api:send-webhook', async (_e, event: string, data: Record<string, unknown>) => {
    const settings = getSettings()
    if (!settings.apiIntegration.enabled || !settings.apiIntegration.webhookUrl) {
      return { success: false, error: 'API integration not configured' }
    }

    try {
      await sendWebhook(settings.apiIntegration.webhookUrl, {
        event,
        timestamp: new Date().toISOString(),
        ...data,
      }, settings.apiIntegration.apiKey)
      return { success: true }
    } catch (err: unknown) {
      return { success: false, error: err instanceof Error ? err.message : String(err) }
    }
  })

  // Open external URL
  ipcMain.handle('shell:openExternal', (_e, url: string) => {
    shell.openExternal(url)
    return true
  })

  // Debug logs
  ipcMain.handle('sip:get-log', () => {
    if (!developerSessionUnlocked) return []
    return sipLogBuffer
  })

  ipcMain.handle('sip:clear-log', () => {
    if (!developerSessionUnlocked) return false
    sipLogBuffer.length = 0
    return true
  })

  ipcMain.handle('sip:set-realtime-log', (_e, enabled: boolean) => {
    if (!developerSessionUnlocked) {
      return { success: false, enabled: false, error: 'developer-unlock-required' }
    }
    realtimeLogEnabled = !!enabled
    return { success: true, enabled: realtimeLogEnabled }
  })

  ipcMain.handle('clipboard:writeText', (_e, text: string) => {
    return writeClipboard(String(text || ''))
  })

  ipcMain.handle('debug:save-log', async () => {
    const denied = denyUnlessDeveloper()
    if (denied) return denied
    const current = sipLogBuffer.map(formatSipLogEntry)
    const currentEntries = new Set(current)
    const earlier = readDecryptedSipLog(getTodayLogPath()).filter((line) => !currentEntries.has(line))
    const boot = readBootTraceTail(Infinity).lines
    const sections = [
      ['Boot trace', boot],
      ['SIP and application logs', [...earlier, ...current].sort((a, b) => a.slice(0, 25).localeCompare(b.slice(0, 25)))],
    ] as const
    const payload = sections.map(([title, lines]) => `=== ${title} ===\n${lines.join('\n')}`).join('\n\n')
    return saveLogToFile(payload, mainWindow)
  })

  ipcMain.handle('debug:open-logs-folder', async () => {
    const denied = denyUnlessDeveloper()
    if (denied) return denied
    const dir = openLogsFolder()
    if (dir) await shell.openPath(dir)
    return { success: !!dir, path: dir }
  })

  ipcMain.handle('debug:get-log-file-path', () => {
    if (!developerSessionUnlocked) return ''
    return getTodayLogPath()
  })

  // Plain-text boot trail — the one log that exists even when the window never did.
  ipcMain.handle('boot:trace', (_e, maxLines?: number) => {
    const denied = denyUnlessDeveloper()
    if (denied) return { ...denied, path: '', exists: false, lines: [] }
    const count = Number(maxLines)
    return readBootTraceTail(Number.isFinite(count) && count > 0 ? count : 200)
  })

  ipcMain.handle('boot:trace-path', () => {
    if (!developerSessionUnlocked) return ''
    return getBootTracePath()
  })

  ipcMain.handle('boot:open-trace', async () => {
    const denied = denyUnlessDeveloper()
    if (denied) return denied
    const success = await openBootTraceFile()
    return { success, path: getBootTracePath() }
  })

  ipcMain.handle('debug:log-error', (_e, message: string, raw?: string) => {
    addLog('error', String(message || ''), raw ? String(raw) : undefined)
    return true
  })

  ipcMain.handle('debug:open-mic-privacy', async () => {
    try {
      if (process.platform === 'win32') {
        await shell.openExternal('ms-settings:privacy-microphone')
        return { success: true }
      }
      if (process.platform === 'darwin') {
        await shell.openExternal(
          'x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone'
        )
        return { success: true }
      }
      return { success: false, error: 'unsupported' }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      return { success: false, error: message }
    }
  })

  ipcMain.handle('socket:status', () => {
    return getSocketServerStatus()
  })

  ipcMain.handle('socket:tls-status', () => {
    return isTlsCertificateTrusted()
  })

  ipcMain.handle('socket:install-tls-cert', async () => {
    const result = await installTlsCertificateToWindows()
    await syncSocketServerFromSettings(true)
    return result
  })

  ipcMain.handle('socket:firefox-enterprise-roots-status', () => {
    return isFirefoxEnterpriseRootsConfigured()
  })

  ipcMain.handle('socket:enable-firefox-enterprise-roots', () => {
    return enableFirefoxEnterpriseRoots()
  })

  ipcMain.handle('socket:restart-firefox', () => {
    return restartFirefox()
  })

  ipcMain.handle('socket:local-network-access-status', () => {
    return isLocalNetworkAccessConfigured()
  })

  ipcMain.handle('socket:enable-local-network-access', () => {
    return enableLocalNetworkAccess()
  })

  ipcMain.handle('socket:restart-chrome', () => {
    return restartChrome()
  })

  ipcMain.handle('socket:restart-edge', () => {
    return restartEdge()
  })

  ipcMain.handle('socket:open-https-trust', async () => {
    try {
      const status = getSocketServerStatus()
      await shell.openExternal(status.httpsUrl + '/')
      return { success: true }
    } catch (err) {
      return {
        success: false,
        error: err instanceof Error ? err.message : String(err),
      }
    }
  })

  ipcMain.handle(
    'socket:emit-nuisance',
    (
      _e,
      payload: { callId: string; nuisanceType: number; nuisanceLabel: string }
    ) => {
      const callId = String(payload?.callId || '')
      const nuisanceType = Number(payload?.nuisanceType)
      const nuisanceLabel = String(payload?.nuisanceLabel || '')
      if (!callId || !Number.isFinite(nuisanceType) || !nuisanceLabel) {
        return { success: false, error: 'Invalid nuisance payload' }
      }
      const call =
        sipEngine?.getCall(callId) ||
        mockCalls.get(callId) ||
        null
      if (!call) {
        return { success: false, error: 'Call not found' }
      }
      return emitNuisanceReport(call, nuisanceType, nuisanceLabel)
    }
  )

  ipcMain.handle('socket:emit-operator', () => {
    return emitOperatorInfo(getSettings().userAccess)
  })

  ipcMain.handle(
    'debug:emulate-incoming-call',
    (
      _e,
      payload?: { callerId?: string; callerName?: string; issabelId?: string }
    ) => {
      if (!developerSessionUnlocked) {
        return { success: false, error: 'Developer mode required' }
      }
      if (!mainWindow || mainWindow.isDestroyed()) {
        return { success: false, error: 'Window not ready' }
      }
      const callerId = String(payload?.callerId || '09121234567').trim() || '09121234567'
      // Mirror the real INVITE path so the blacklist can be exercised without a PBX
      if (getSettings().blacklistEnabled && blacklistExists(callerId)) {
        addLog('info', `[blacklist] emulate blocked caller=${callerId}`)
        recordBlacklistHit(callerId, `mock-${Date.now()}`)
        return { success: true, blocked: true }
      }
      const call = createMockIncomingCall(payload || {})
      mockCalls.set(call.id, call)
      mainWindow.webContents.send('sip:incoming-call', call)
      sendWebhookForEvent('incoming_call', call)
      emitIncomingCall(call)
      return { success: true, callId: call.id, blocked: false }
    }
  )

  // Ringtones
  ipcMain.handle('ringtone:list', () => {
    ensureDefaultRingtones()
    return listRingtones()
  })

  ipcMain.handle('ringtone:import', async () => {
    return pickAndImportRingtone(mainWindow)
  })

  ipcMain.handle('ringtone:read-data-url', (_e, filePath: string) => {
    return ringtoneToDataUrl(filePath)
  })

  ipcMain.handle('ringtone:resolve', (_e, preset: string, customPath: string) => {
    return resolveRingtonePath(preset || 'classic', customPath || '')
  })

  // Call recordings
  ipcMain.handle('recording:get-default-path', () => {
    if (!developerSessionUnlocked) return ''
    return getDefaultRecordingDir()
  })

  ipcMain.handle('recording:get-resolved-path', () => {
    if (!developerSessionUnlocked) return ''
    return ensureRecordingDir()
  })

  ipcMain.handle('recording:pick-folder', async () => {
    const denied = denyUnlessDeveloper()
    if (denied) return denied
    return pickRecordingFolder(mainWindow)
  })

  ipcMain.handle('recording:open-folder', async () => {
    const denied = denyUnlessDeveloper()
    if (denied) return denied
    return openRecordingFolder()
  })

  ipcMain.handle('recording:reveal-file', async (_e, filePath: string) => {
    const denied = denyUnlessDeveloper()
    if (denied) return denied
    return revealRecordingFile(String(filePath || ''))
  })

  ipcMain.handle('recording:read-data-url', (_e, filePath: string) => {
    return recordingToDataUrl(String(filePath || ''))
  })

  ipcMain.handle('history:get', () => getCallHistory())
  ipcMain.handle('history:set', (_e, records: unknown) => setCallHistory(records))
  ipcMain.handle('history:add', (_e, record: unknown) => addCallHistoryRecord(record))
  ipcMain.handle('history:remove', (_e, id: string) => removeCallHistoryRecord(String(id || '')))
  ipcMain.handle('history:clear', () => clearCallHistory())
  ipcMain.handle('history:merge', (_e, records: unknown) => mergeCallHistory(records))

  // Caller blacklist (local source of truth + backend logging)
  ipcMain.handle('blacklist:list', () => getBlacklist())

  ipcMain.handle('blacklist:has', (_e, number: string) => blacklistExists(String(number || '')))

  ipcMain.handle('blacklist:add', (_e, payload: BlacklistAddInput) => {
    const entry = addBlacklistEntry(payload || ({} as BlacklistAddInput))
    if (!entry) {
      return { success: false, error: 'شماره تماس‌گیرنده نامعتبر است' }
    }
    return { success: true, entry }
  })

  ipcMain.handle('blacklist:remove', (_e, id: string) => ({
    success: true,
    entries: removeBlacklistEntry(String(id || '')),
  }))

  ipcMain.handle('blacklist:clear', () => ({ success: true, entries: clearBlacklist() }))

  ipcMain.handle('blacklist:resync', async (_e, id: string) => {
    const entry = await resyncBlacklistEntry(String(id || ''))
    if (!entry) return { success: false, error: 'blacklist-entry-not-found' }
    return { success: entry.syncState === 'synced', entry, error: entry.syncError }
  })

  // Auth / shift APIs (main-process fetch avoids renderer CORS)
  ipcMain.handle('auth:shift-info', async (_e, nationalCode: string) => {
    return postShiftInfo(String(nationalCode || ''))
  })

  ipcMain.handle('auth:login', async (_e, username: string, password: string) => {
    return postAuthLogin(String(username || ''), String(password || ''), currentAppVersion())
  })

  ipcMain.handle('auth:clear-session', async () => {
    developerSessionUnlocked = false
    try {
      await hangupAllCalls()
    } catch {
      /* continue */
    }
    try {
      await stopSipEngine()
    } catch {
      /* continue */
    }
    clearLoginSessionCache()
    return getSettingsForRenderer(false)
  })

  ipcMain.handle('system:server-time', async () => {
    return fetchEmdadServerTime()
  })

  ipcMain.handle('system:open-date-settings', async () => {
    try {
      await shell.openExternal('ms-settings:dateandtime')
      return { success: true }
    } catch (err) {
      return {
        success: false,
        error: err instanceof Error ? err.message : String(err),
      }
    }
  })

  ipcMain.handle('extensions:status', async (_e, provinceId: number) => {
    return getExtensionsStatus(Number(provinceId))
  })

  ipcMain.handle(
    'extensions:reserve',
    async (
      _e,
      payload: { provinceId: number; nationalCode: string; extension: string }
    ) => {
      const response = await postReserveExtension({
        provinceId: Number(payload?.provinceId),
        nationalCode: String(payload?.nationalCode || ''),
        extension: String(payload?.extension || ''),
        appVersion: currentAppVersion(),
      })
      if (response.ok && getSettings().dndEnabled) {
        void reportDnd('start')
      }
      if (response.ok) {
        void syncOperatorAppVersion()
      }
      return response
    }
  )

  ipcMain.handle(
    'extensions:logout',
    async (
      _e,
      payload: { nationalCode: string; extension: string; provinceId?: number }
    ) => {
      if (getSettings().dndEnabled) {
        await reportDnd('end')
      }
      return postLogoutExtension({
        nationalCode: String(payload?.nationalCode || ''),
        extension: String(payload?.extension || ''),
        provinceId:
          typeof payload?.provinceId === 'number' ? payload.provinceId : undefined,
      })
    }
  )

  ipcMain.handle('sip:reconnect', async () => {
    try {
      if (sipEngine) {
        await sipEngine.stop()
        sipEngine = null
      }
      const account = getActiveAccount()
      if (!account) {
        return { success: false, error: 'No account configured' }
      }
      sipEngine = new SipEngine()
      setupSipCallbacks(sipEngine, win)
      await sipEngine.configure(account)
      await sipEngine.start()
      await sipEngine.register()
      return { success: true }
    } catch (err: unknown) {
      return { success: false, error: err instanceof Error ? err.message : String(err) }
    }
  })
}

function setupSipCallbacks(engine: SipEngine, win: BrowserWindow) {
  engine.on('registration-status', (status) => {
    win.webContents.send('sip:registration-status', status)
  })

  engine.on('outgoing-call', (callInfo: CallInfo) => {
    win.webContents.send('sip:outgoing-call', callInfo)
  })

  engine.on('incoming-call', (callInfo: CallInfo) => {
    win.webContents.send('sip:incoming-call', callInfo)
    sendWebhookForEvent('incoming_call', callInfo)
    emitIncomingCall(callInfo)
    void reportCallEvent('incoming', {
      callId: callInfo.callId || callInfo.id,
      issabelId: callInfo.issabelId,
      mobile: callInfo.remoteNumber,
      direction: callInfo.direction,
    })
  })

  engine.on('call-state', (data) => {
    win.webContents.send('sip:call-state', data)
    if (data.state === 'active') {
      const call = engine?.getCall(data.callId)
      if (call) {
        sendWebhookForEvent('call_answered', call)
        emitCallAnswered(call)
        openScreenPop(call)
        if (call.direction === 'inbound') {
          void reportCallEvent('answered', {
            callId: call.callId || call.id,
            issabelId: call.issabelId,
            mobile: call.remoteNumber,
            direction: call.direction,
          })
        }
      }
    }
    if (data.state === 'ended') {
      const call = engine?.getCall(data.callId)
      if (call) {
        sendWebhookForEvent('call_ended', call)
        emitCallEnded(call)
      }
    }
  })

  engine.on('call-ended', (data) => {
    if (!data?.silent) {
      win.webContents.send('sip:call-ended', data)
    }
    void reportEndedCall(data)
  })

  engine.on('transfer-status', (data) => {
    win.webContents.send('sip:transfer-status', data)
  })

  engine.on('dtmf-sent', (data) => {
    win.webContents.send('sip:dtmf-sent', data)
  })

  engine.on('error', (err) => {
    console.error('SIP Error:', err)
  })

  engine.on('audio-out', (data: { callId: string; pcm: Buffer }) => {
    if (!win.isDestroyed()) {
      win.webContents.send('sip:audio-out', {
        callId: data.callId,
        pcm: data.pcm,
      })
    }
  })
}

// Mic PCM from renderer
ipcMain.on('sip:audio-in', (_e, callId: string, pcm: Uint8Array) => {
  if (sipEngine && callId && pcm) {
    sipEngine.sendPcmAudio(callId, Buffer.from(pcm))
  }
})


async function sendWebhookForEvent(event: string, call: CallInfo) {
  const settings = getSettings()
  const api = settings.apiIntegration
  if (!api.enabled || !api.webhookUrl) return

  const eventMap: Record<string, boolean> = {
    incoming_call: api.events.incomingCall,
    call_answered: api.events.callAnswered,
    call_ended: api.events.callEnded,
    call_missed: api.events.callMissed,
  }

  if (!eventMap[event]) return

  const payload: Record<string, unknown> = {
    event,
    call_id: call.id,
    caller_id: call.remoteNumber,
    caller_name: call.remoteName,
    extension: call.localNumber,
    direction: call.direction,
    duration: call.duration,
    timestamp: new Date().toISOString(),
  }

  // Only ended calls carry an attribution; ringing/answered must not send one.
  if (event === 'call_ended') {
    payload.hangup_by = call.hangupBy || 'unknown'
  }

  // Auto-fill fields
  for (const field of api.autoFillFields) {
    if (field.source === 'custom') {
      payload[field.key] = field.customValue
    }
  }

  try {
    await sendWebhook(api.webhookUrl, payload, api.apiKey)
  } catch (err) {
    console.error('Webhook failed:', err)
  }
}

function pad2(n: number): string {
  return n.toString().padStart(2, '0')
}

function formatAnswerParts(answerTime: number): { date: string; time: string; datetime: string } {
  const d = new Date(answerTime > 0 ? answerTime : Date.now())
  const date = `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`
  const time = `${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`
  return { date, time, datetime: d.toISOString() }
}

function resolveScreenPopValue(source: ScreenPopParamSource, call: CallInfo, customValue?: string): string {
  const answered = formatAnswerParts(call.answerTime)
  switch (source) {
    case 'caller_id':
      return call.remoteNumber || ''
    case 'caller_name':
      return call.remoteName || ''
    case 'extension':
      return call.localNumber || getActiveAccount()?.displayName || getActiveAccount()?.username || ''
    case 'issabel_id':
      return call.issabelId || ''
    case 'call_id':
      return call.callId || call.id || ''
    case 'direction':
      return call.direction || ''
    case 'answer_date':
      return answered.date
    case 'answer_time':
      return answered.time
    case 'answer_datetime':
      return answered.datetime
    case 'custom':
      return customValue || ''
    default:
      return ''
  }
}

function openScreenPop(call: CallInfo): void {
  const screenPop = getSettings().screenPop
  if (!screenPop?.enabled || !screenPop.baseUrl?.trim()) return

  try {
    const url = new URL(screenPop.baseUrl.trim())
    const params: ScreenPopParam[] = screenPop.params || []
    for (const param of params) {
      const name = (param.name || '').trim()
      if (!name) continue
      url.searchParams.set(name, resolveScreenPopValue(param.source, call, param.customValue))
    }
    void shell.openExternal(url.toString())
  } catch (err) {
    console.error('Screen pop failed:', err)
  }
}

function sendWebhook(url: string, data: Record<string, unknown>, apiKey?: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const urlObj = new URL(url)
    const body = JSON.stringify(data)
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      'Content-Length': Buffer.byteLength(body).toString(),
    }
    if (apiKey) {
      headers['Authorization'] = `Bearer ${apiKey}`
    }

    const transport = urlObj.protocol === 'https:' ? https : http
    const req = transport.request(
      {
        hostname: urlObj.hostname,
        port: urlObj.port,
        path: urlObj.pathname,
        method: 'POST',
        headers,
      },
      (res) => {
        res.resume()
        resolve()
      }
    )

    req.on('error', reject)
    req.write(body)
    req.end()
  })
}

function createMockIncomingCall(input: {
  callerId?: string
  callerName?: string
  issabelId?: string
}): CallInfo {
  const account = getActiveAccount()
  const now = Date.now()
  const id = `mock-${now}`
  const callerId = String(input.callerId || '09121234567').trim() || '09121234567'
  return {
    id,
    state: 'incoming',
    direction: 'inbound',
    remoteNumber: callerId,
    remoteName: String(input.callerName || 'Caller').trim() || 'Caller',
    localNumber: account?.displayName || account?.username || 'ext',
    issabelId: String(input.issabelId || `mock-issabel-${now}`).trim(),
    startTime: now,
    answerTime: 0,
    endTime: 0,
    duration: 0,
    isMuted: false,
    isOnHold: false,
    isRecording: false,
    codec: 'PCMU',
    remoteRtpPort: 0,
    remoteRtpAddress: '',
    localRtpPort: 0,
    callId: id,
    fromTag: 'mock-from',
    toTag: 'mock-to',
  }
}

function answerMockIncomingCall(callId: string): boolean {
  const call = mockCalls.get(callId)
  if (!call || !mainWindow || mainWindow.isDestroyed()) return false

  call.state = 'active'
  call.answerTime = Date.now()
  mockCalls.set(callId, call)

  mainWindow.webContents.send('sip:call-state', {
    callId,
    state: 'active',
    answerTime: call.answerTime,
    isMuted: false,
    isOnHold: false,
    duration: 0,
    call: { ...call },
  })
  sendWebhookForEvent('call_answered', call)
  emitCallAnswered(call)
  openScreenPop(call)
  return true
}

function hangupMockCall(callId: string): boolean {
  const call = mockCalls.get(callId)
  if (!call || !mainWindow || mainWindow.isDestroyed()) return false

  call.state = 'ended'
  call.endTime = Date.now()
  // Mock/test teardown is operator-initiated (the app/form pressed END).
  call.hangupBy = 'operator'
  if (call.answerTime > 0) {
    call.duration = Math.max(0, Math.floor((call.endTime - call.answerTime) / 1000))
  }
  mockCalls.delete(callId)

  sendWebhookForEvent(
    call.answerTime > 0 ? 'call_ended' : 'call_missed',
    call
  )
  emitCallEnded(call)
  mainWindow.webContents.send('sip:call-state', {
    callId,
    state: 'ended',
    duration: call.duration,
    call: { ...call },
  })
  mainWindow.webContents.send('sip:call-ended', {
    callId,
    duration: call.duration,
    result: call.answerTime > 0 ? 'answered' : 'rejected',
  })
  return true
}

async function hangupAllCalls(): Promise<void> {
  const active = sipEngine?.getActiveCalls() ?? []
  const callIds = active.map((call) => call.id)
  addLog(
    'info',
    `[call] HANGUP_ALL source=form-end_call count=${callIds.length} numbers=${active.map((c) => c.remoteNumber).join(',') || '(none)'} callIds=${callIds.join(',') || '(none)'}`
  )

  for (const callId of callIds) {
    try {
      await sipEngine?.hangupCall(callId)
    } catch {
      // Keep hanging up the remaining calls.
    }
  }

  for (const callId of [...mockCalls.keys()]) {
    hangupMockCall(callId)
  }
}

const digitsOf = (v: unknown) => String(v ?? '').replace(/\D+/g, '')

async function endCallsForPayload(payload?: {
  call_id?: string; sip_call_id?: string; issabel_id?: string; phone?: string
}): Promise<void> {
  const callId = String(payload?.call_id || '').trim()
  const sipCallId = String(payload?.sip_call_id || '').trim()
  const issabelId = String(payload?.issabel_id || '').trim()
  const phone = digitsOf(payload?.phone)
  const hasIdentity = Boolean(callId || sipCallId || issabelId || phone)

  const matches = (c: CallInfo): boolean => {
    if (!hasIdentity) return true                       // legacy: no id → end all
    if (callId && (c.id === callId || c.callId === callId)) return true
    if (sipCallId && (c.callId === sipCallId || c.id === sipCallId)) return true
    if (issabelId && c.issabelId === issabelId) return true
    if (phone && digitsOf(c.remoteNumber) === phone) return true
    return false
  }

  const targets = (sipEngine?.getActiveCalls() ?? []).filter(matches)
  addLog('info',
    `[call] END_SELECTIVE source=form-end_call count=${targets.length} numbers=${targets.map((c) => c.remoteNumber).join(',') || '(none)'} id=${callId || sipCallId || issabelId || phone || '(all)'}`)

  for (const call of targets) {
    try { await sipEngine?.hangupCall(call.id) } catch { /* keep hanging up the rest */ }
  }

  if (!hasIdentity) {
    for (const mockId of [...mockCalls.keys()]) hangupMockCall(mockId)
  }
}

/** Graceful SIP teardown (used on Quit). */
export async function stopSipEngine(): Promise<void> {
  if (!sipEngine) return
  try {
    await sipEngine.stop()
  } catch {}
  sipEngine = null
}


