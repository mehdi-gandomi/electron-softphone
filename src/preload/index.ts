import { contextBridge, ipcRenderer } from 'electron'

export interface ElectronAPI {
  // Window controls
  window: {
    minimize: () => void
    maximize: () => void
    close: () => void
    toggleAlwaysOnTop: () => void
  }

  // Settings
  settings: {
    get: () => Promise<Record<string, unknown>>
    set: (key: string, value: unknown) => Promise<boolean>
    unlockDeveloper: (key: string) => Promise<{ success: boolean }>
    lockDeveloper: () => Promise<boolean>
    isDeveloperUnlocked: () => Promise<boolean>
    resetBuildDefaults: () => Promise<Record<string, unknown>>
  }

  // Accounts
  accounts: {
    list: () => Promise<unknown[]>
    add: (account: unknown) => Promise<boolean>
    update: (id: string, updates: unknown) => Promise<boolean>
    remove: (id: string) => Promise<{ success: boolean; error?: string } | boolean>
    setActive: (id: string) => Promise<boolean>
  }

  // SIP
  sip: {
    start: () => Promise<{ success: boolean; error?: string }>
    stop: () => Promise<{ success: boolean }>
    configure: (account: unknown) => Promise<{ success: boolean; error?: string }>
    register: () => Promise<{ success: boolean; error?: string }>
    unregister: () => Promise<{ success: boolean; error?: string }>
    makeCall: (number: string) => Promise<{ success: boolean; callId?: string; error?: string }>
    answerCall: (callId: string) => Promise<{ success: boolean }>
    hangupCall: (callId: string) => Promise<{ success: boolean }>
    holdCall: (callId: string) => Promise<{ success: boolean }>
    unholdCall: (callId: string) => Promise<{ success: boolean }>
    transferCall: (callId: string, target: string) => Promise<{ success: boolean }>
    sendDtmf: (callId: string, digit: string) => Promise<{ success: boolean }>
    muteCall: (callId: string, muted: boolean) => Promise<{ success: boolean }>
    getActiveCalls: () => Promise<unknown[]>
    getCall: (callId: string) => Promise<unknown>
    getLog: () => Promise<Array<{ timestamp: number; direction: string; message: string; raw?: string }>>
    clearLog: () => Promise<boolean>
    setRealtimeLog: (enabled: boolean) => Promise<{ success: boolean; enabled: boolean; error?: string }>
    reconnect: () => Promise<{ success: boolean; error?: string }>
    sendAudio: (callId: string, pcm: ArrayBuffer) => void
    onAudio: (callback: (data: { callId: string; pcm: Uint8Array }) => void) => void
    offAudio: () => void
  }

  // API Integration
  api: {
    sendWebhook: (event: string, data: Record<string, unknown>) => Promise<{ success: boolean; error?: string }>
  }

  socket: {
    status: () => Promise<{
      running: boolean
      httpsRunning: boolean
      enabled: boolean
      reachable: boolean
      host: string
      port: number
      httpsPort: number
      url: string
      httpsUrl: string
      clients: number
      detail: string
    }>
    tlsStatus: () => Promise<{
      installed: boolean
      thumbprint?: string
      error?: string
    }>
    installTlsCert: () => Promise<{
      success: boolean
      alreadyInstalled?: boolean
      thumbprint?: string
      error?: string
      message?: string
    }>
    firefoxEnterpriseRootsStatus: () => Promise<{
      configured: boolean
      profilesChecked: number
      detail?: string
    }>
    enableFirefoxEnterpriseRoots: () => Promise<{
      success: boolean
      profilesUpdated: number
      profilePaths: string[]
      policyPath?: string
      alreadyConfigured?: boolean
      error?: string
      message?: string
    }>
    restartFirefox: () => Promise<{
      success: boolean
      killed: boolean
      launched: boolean
      exePath?: string
      error?: string
      message?: string
    }>
    localNetworkAccessStatus: () => Promise<{
      chrome: boolean
      edge: boolean
      detail?: string
    }>
    enableLocalNetworkAccess: () => Promise<{
      success: boolean
      chromeUpdated: boolean
      edgeUpdated: boolean
      error?: string
      message?: string
    }>
    restartChrome: () => Promise<{
      success: boolean
      killed: boolean
      launched: boolean
      exePath?: string
      error?: string
      message?: string
    }>
    restartEdge: () => Promise<{
      success: boolean
      killed: boolean
      launched: boolean
      exePath?: string
      error?: string
      message?: string
    }>
    openHttpsTrustPage: () => Promise<{ success: boolean; error?: string }>
    emitNuisance: (payload: {
      callId: string
      nuisanceType: number
      nuisanceLabel: string
    }) => Promise<{ success: boolean; error?: string; clients?: number }>
    emitOperator: () => Promise<{ success: boolean; error?: string; clients?: number }>
  }

  // Event listeners
  on: (channel: string, callback: (...args: unknown[]) => void) => void
  off: (channel: string, callback: (...args: unknown[]) => void) => void

  clipboard: {
    writeText: (text: string) => Promise<boolean>
  }

  debug: {
    saveLog: (text: string) => Promise<{ success: boolean; path?: string; error?: string }>
    openLogsFolder: () => Promise<{ success: boolean; path?: string }>
    getLogFilePath: () => Promise<string>
    emulateIncomingCall: (payload?: {
      callerId?: string
      callerName?: string
      issabelId?: string
    }) => Promise<{ success: boolean; callId?: string; blocked?: boolean; error?: string }>
    logError: (message: string, raw?: string) => Promise<boolean>
    openMicPrivacySettings: () => Promise<{ success: boolean; error?: string }>
  }

  /** Plain-text main-process boot trail (startup-trace.log). Developer-gated. */
  boot: {
    trace: (maxLines?: number) => Promise<{
      path: string
      exists: boolean
      lines: string[]
      error?: string
    }>
    tracePath: () => Promise<string>
    openTrace: () => Promise<{ success: boolean; path?: string; error?: string }>
  }

  ringtone: {
    list: () => Promise<Array<{ id: string; name: string; path: string; builtin: boolean }>>
    import: () => Promise<{ success: boolean; path?: string; name?: string; error?: string }>
    readDataUrl: (filePath: string) => Promise<{ success: boolean; dataUrl?: string; error?: string }>
    resolve: (preset: string, customPath: string) => Promise<string>
  }

  recording: {
    getDefaultPath: () => Promise<string>
    getResolvedPath: () => Promise<string>
    pickFolder: () => Promise<{ success: boolean; path?: string; error?: string }>
    openFolder: () => Promise<{ success: boolean; path?: string }>
    revealFile: (filePath: string) => Promise<{ success: boolean; error?: string }>
    readDataUrl: (filePath: string) => Promise<{ success: boolean; dataUrl?: string; error?: string }>
  }

  history: {
    get: () => Promise<import('../shared/types').CallRecord[]>
    set: (records: import('../shared/types').CallRecord[]) => Promise<import('../shared/types').CallRecord[]>
    add: (record: import('../shared/types').CallRecord) => Promise<import('../shared/types').CallRecord[]>
    remove: (id: string) => Promise<import('../shared/types').CallRecord[]>
    clear: () => Promise<import('../shared/types').CallRecord[]>
    merge: (records: import('../shared/types').CallRecord[]) => Promise<import('../shared/types').CallRecord[]>
  }

  blacklist: {
    list: () => Promise<import('../shared/types').BlacklistEntry[]>
    has: (number: string) => Promise<boolean>
    add: (
      payload: import('../shared/types').BlacklistAddInput
    ) => Promise<{ success: boolean; entry?: import('../shared/types').BlacklistEntry; error?: string }>
    remove: (id: string) => Promise<{ success: boolean; entries: import('../shared/types').BlacklistEntry[] }>
    clear: () => Promise<{ success: boolean; entries: import('../shared/types').BlacklistEntry[] }>
    resync: (id: string) => Promise<{
      success: boolean
      entry?: import('../shared/types').BlacklistEntry
      error?: string
    }>
  }

  auth: {
    shiftInfo: (nationalCode: string) => Promise<{
      ok: boolean
      status: number
      json: unknown | null
      error?: string
    }>
    login: (username: string, password: string) => Promise<{
      ok: boolean
      status: number
      json: unknown | null
      error?: string
    }>
    clearSession: () => Promise<Record<string, unknown>>
  }

  system: {
    serverTime: () => Promise<{
      ok: boolean
      status: number
      json: unknown | null
      error?: string
    }>
    openDateSettings: () => Promise<{ success: boolean; error?: string }>
  }

  extensions: {
    status: (provinceId: number) => Promise<{
      ok: boolean
      status: number
      json: unknown | null
      error?: string
    }>
    reserve: (payload: {
      provinceId: number
      nationalCode: string
      extension: string
    }) => Promise<{
      ok: boolean
      status: number
      json: unknown | null
      error?: string
    }>
    logout: (payload: {
      nationalCode: string
      extension: string
      provinceId?: number
    }) => Promise<{
      ok: boolean
      status: number
      json: unknown | null
      error?: string
    }>
  }

  updater: {
    status: () => Promise<import('../shared/types').UpdaterStatus>
    check: () => Promise<import('../shared/types').UpdaterStatus>
    download: () => Promise<import('../shared/types').UpdaterStatus>
    install: () => Promise<{ success: boolean; error?: string }>
    openRelease: () => Promise<{ success: boolean; error?: string }>
    onStatus: (callback: (status: import('../shared/types').UpdaterStatus) => void) => () => void
  }
}

/**
 * Tracks the wrapper registered with ipcRenderer for each callback passed to
 * `api.on`, so `api.off` can remove exactly that wrapper — ipcRenderer's
 * removeListener only matches the function actually passed to `on`, not the
 * original callback (a wrapper is what's really registered).
 */
const ipcListeners = new Map<
  string,
  Map<(...args: unknown[]) => void, (event: Electron.IpcRendererEvent, ...args: unknown[]) => void>
>()

const api: ElectronAPI = {
  window: {
    minimize: () => ipcRenderer.send('window:minimize'),
    maximize: () => ipcRenderer.send('window:maximize'),
    close: () => ipcRenderer.send('window:close'),
    toggleAlwaysOnTop: () => ipcRenderer.send('window:toggle-always-on-top'),
  },

  settings: {
    get: () => ipcRenderer.invoke('settings:get'),
    set: (key, value) => ipcRenderer.invoke('settings:set', key, value),
    unlockDeveloper: (key) => ipcRenderer.invoke('settings:unlockDeveloper', key),
    lockDeveloper: () => ipcRenderer.invoke('settings:lockDeveloper'),
    isDeveloperUnlocked: () => ipcRenderer.invoke('settings:isDeveloperUnlocked'),
    resetBuildDefaults: () => ipcRenderer.invoke('settings:resetBuildDefaults'),
  },

  accounts: {
    list: () => ipcRenderer.invoke('accounts:list'),
    add: (account) => ipcRenderer.invoke('accounts:add', account),
    update: (id, updates) => ipcRenderer.invoke('accounts:update', id, updates),
    remove: (id) => ipcRenderer.invoke('accounts:remove', id),
    setActive: (id) => ipcRenderer.invoke('accounts:setActive', id),
  },

  sip: {
    start: () => ipcRenderer.invoke('sip:start'),
    stop: () => ipcRenderer.invoke('sip:stop'),
    configure: (account) => ipcRenderer.invoke('sip:configure', account),
    register: () => ipcRenderer.invoke('sip:register'),
    unregister: () => ipcRenderer.invoke('sip:unregister'),
    makeCall: (number) => ipcRenderer.invoke('sip:make-call', number),
    answerCall: (callId) => ipcRenderer.invoke('sip:answer-call', callId),
    hangupCall: (callId) => ipcRenderer.invoke('sip:hangup-call', callId),
    holdCall: (callId) => ipcRenderer.invoke('sip:hold-call', callId),
    unholdCall: (callId) => ipcRenderer.invoke('sip:unhold-call', callId),
    transferCall: (callId, target) => ipcRenderer.invoke('sip:transfer-call', callId, target),
    sendDtmf: (callId, digit) => ipcRenderer.invoke('sip:send-dtmf', callId, digit),
    muteCall: (callId, muted) => ipcRenderer.invoke('sip:mute-call', callId, muted),
    getActiveCalls: () => ipcRenderer.invoke('sip:get-active-calls'),
    getCall: (callId) => ipcRenderer.invoke('sip:get-call', callId),
    getLog: () => ipcRenderer.invoke('sip:get-log'),
    clearLog: () => ipcRenderer.invoke('sip:clear-log'),
    setRealtimeLog: (enabled) => ipcRenderer.invoke('sip:set-realtime-log', enabled),
    reconnect: () => ipcRenderer.invoke('sip:reconnect'),
    sendAudio: (callId, pcm) => {
      ipcRenderer.send('sip:audio-in', callId, pcm)
    },
    onAudio: (callback) => {
      const handler = (_event: Electron.IpcRendererEvent, data: { callId: string; pcm: Uint8Array }) => {
        callback(data)
      }
      // Store for offAudio
      ;(ipcRenderer as unknown as { __audioHandler?: typeof handler }).__audioHandler = handler
      ipcRenderer.on('sip:audio-out', handler)
    },
    offAudio: () => {
      const handler = (ipcRenderer as unknown as { __audioHandler?: (...args: unknown[]) => void }).__audioHandler
      if (handler) {
        ipcRenderer.removeListener('sip:audio-out', handler)
        delete (ipcRenderer as unknown as { __audioHandler?: unknown }).__audioHandler
      }
    },
  },

  api: {
    sendWebhook: (event, data) => ipcRenderer.invoke('api:send-webhook', event, data),
  },

  socket: {
    status: () => ipcRenderer.invoke('socket:status'),
    tlsStatus: () => ipcRenderer.invoke('socket:tls-status'),
    installTlsCert: () => ipcRenderer.invoke('socket:install-tls-cert'),
    firefoxEnterpriseRootsStatus: () =>
      ipcRenderer.invoke('socket:firefox-enterprise-roots-status'),
    enableFirefoxEnterpriseRoots: () =>
      ipcRenderer.invoke('socket:enable-firefox-enterprise-roots'),
    restartFirefox: () => ipcRenderer.invoke('socket:restart-firefox'),
    localNetworkAccessStatus: () =>
      ipcRenderer.invoke('socket:local-network-access-status'),
    enableLocalNetworkAccess: () =>
      ipcRenderer.invoke('socket:enable-local-network-access'),
    restartChrome: () => ipcRenderer.invoke('socket:restart-chrome'),
    restartEdge: () => ipcRenderer.invoke('socket:restart-edge'),
    openHttpsTrustPage: () => ipcRenderer.invoke('socket:open-https-trust'),
    emitNuisance: (payload) => ipcRenderer.invoke('socket:emit-nuisance', payload),
    emitOperator: () => ipcRenderer.invoke('socket:emit-operator'),
  },

  clipboard: {
    writeText: (text) => ipcRenderer.invoke('clipboard:writeText', text),
  },

  debug: {
    saveLog: (text) => ipcRenderer.invoke('debug:save-log', text),
    openLogsFolder: () => ipcRenderer.invoke('debug:open-logs-folder'),
    getLogFilePath: () => ipcRenderer.invoke('debug:get-log-file-path'),
    emulateIncomingCall: (payload) =>
      ipcRenderer.invoke('debug:emulate-incoming-call', payload),
    logError: (message, raw) => ipcRenderer.invoke('debug:log-error', message, raw),
    openMicPrivacySettings: () => ipcRenderer.invoke('debug:open-mic-privacy'),
  },

  boot: {
    trace: (maxLines) => ipcRenderer.invoke('boot:trace', maxLines),
    tracePath: () => ipcRenderer.invoke('boot:trace-path'),
    openTrace: () => ipcRenderer.invoke('boot:open-trace'),
  },

  ringtone: {
    list: () => ipcRenderer.invoke('ringtone:list'),
    import: () => ipcRenderer.invoke('ringtone:import'),
    readDataUrl: (filePath) => ipcRenderer.invoke('ringtone:read-data-url', filePath),
    resolve: (preset, customPath) => ipcRenderer.invoke('ringtone:resolve', preset, customPath),
  },

  recording: {
    getDefaultPath: () => ipcRenderer.invoke('recording:get-default-path'),
    getResolvedPath: () => ipcRenderer.invoke('recording:get-resolved-path'),
    pickFolder: () => ipcRenderer.invoke('recording:pick-folder'),
    openFolder: () => ipcRenderer.invoke('recording:open-folder'),
    revealFile: (filePath) => ipcRenderer.invoke('recording:reveal-file', filePath),
    readDataUrl: (filePath) => ipcRenderer.invoke('recording:read-data-url', filePath),
  },

  history: {
    get: () => ipcRenderer.invoke('history:get'),
    set: (records) => ipcRenderer.invoke('history:set', records),
    add: (record) => ipcRenderer.invoke('history:add', record),
    remove: (id) => ipcRenderer.invoke('history:remove', id),
    clear: () => ipcRenderer.invoke('history:clear'),
    merge: (records) => ipcRenderer.invoke('history:merge', records),
  },

  blacklist: {
    list: () => ipcRenderer.invoke('blacklist:list'),
    has: (number) => ipcRenderer.invoke('blacklist:has', number),
    add: (payload) => ipcRenderer.invoke('blacklist:add', payload),
    remove: (id) => ipcRenderer.invoke('blacklist:remove', id),
    clear: () => ipcRenderer.invoke('blacklist:clear'),
    resync: (id) => ipcRenderer.invoke('blacklist:resync', id),
  },

  auth: {
    shiftInfo: (nationalCode) => ipcRenderer.invoke('auth:shift-info', nationalCode),
    login: (username, password) => ipcRenderer.invoke('auth:login', username, password),
    clearSession: () => ipcRenderer.invoke('auth:clear-session'),
  },

  system: {
    serverTime: () => ipcRenderer.invoke('system:server-time'),
    openDateSettings: () => ipcRenderer.invoke('system:open-date-settings'),
  },

  extensions: {
    status: (provinceId) => ipcRenderer.invoke('extensions:status', provinceId),
    reserve: (payload) => ipcRenderer.invoke('extensions:reserve', payload),
    logout: (payload) => ipcRenderer.invoke('extensions:logout', payload),
  },

  updater: {
    status: () => ipcRenderer.invoke('updater:status'),
    check: () => ipcRenderer.invoke('updater:check'),
    download: () => ipcRenderer.invoke('updater:download'),
    install: () => ipcRenderer.invoke('updater:install'),
    openRelease: () => ipcRenderer.invoke('updater:open-release'),
    onStatus: (callback) => {
      const handler = (_event: Electron.IpcRendererEvent, next: import('../shared/types').UpdaterStatus) => {
        callback(next)
      }
      ipcRenderer.on('updater:status', handler)
      return () => {
        ipcRenderer.removeListener('updater:status', handler)
      }
    },
  },

  on: (channel, callback) => {
    const wrapper = (_event: Electron.IpcRendererEvent, ...args: unknown[]) => callback(...args)
    if (!ipcListeners.has(channel)) ipcListeners.set(channel, new Map())
    ipcListeners.get(channel)!.set(callback, wrapper)
    ipcRenderer.on(channel, wrapper)
  },

  off: (channel, callback) => {
    const byChannel = ipcListeners.get(channel)
    if (!byChannel) return
    const wrapper = byChannel.get(callback)
    if (wrapper) {
      ipcRenderer.removeListener(channel, wrapper)
      byChannel.delete(callback)
    }
  },
}

contextBridge.exposeInMainWorld('api', api)
