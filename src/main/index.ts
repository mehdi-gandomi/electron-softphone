import { app, BrowserWindow, crashReporter, globalShortcut, ipcMain, session, systemPreferences } from 'electron'
import path from 'path'
import { initIpc, stopSipEngine } from './ipc'
import { createTray, destroyTray, isAppQuitting, getResourcePath } from './tray'
import { getSettings, initSettingsStore } from './store'
import { ensureDefaultRingtones, migratePlainSipLogs } from './ringtone'
import { syncOperatorAppVersion } from './operatorMetrics'
import { stopSocketServer } from './socketServer'
import { applyProxySettings } from './proxy'
import { addLog } from './sip/transport'
import { bootTrace, bootTraceError, bootTraceFatal } from './bootTrace'

let mainWindow: BrowserWindow | null = null

/**
 * A window that never reaches ready-to-show is the "nothing happens" case.
 * Two stages on purpose: a slow PC (AV scan, cold disk, dev server) is allowed
 * to take the full first window before anything alarming is reported.
 */
const BOOT_WINDOW_SLOW_MS = 20_000
const BOOT_WINDOW_STUCK_MS = 60_000
let bootWindowShown = false
let bootWatchdogSlow: NodeJS.Timeout | null = null
let bootWatchdogStuck: NodeJS.Timeout | null = null

function clearBootWatchdogs(): void {
  if (bootWatchdogSlow) {
    clearTimeout(bootWatchdogSlow)
    bootWatchdogSlow = null
  }
  if (bootWatchdogStuck) {
    clearTimeout(bootWatchdogStuck)
    bootWatchdogStuck = null
  }
}

// Match electron-builder appId so Windows treats shortcut + running app as one
if (process.platform === 'win32') {
  app.setAppUserModelId('com.emdadphone.app')
}

// Registered before anything else can fail, and outside app.whenReady(), so a
// throw during module init or store migration still lands in the boot trail.
process.on('uncaughtException', (err) => {
  bootTraceError('uncaughtException', err)
  console.error('Uncaught exception (kept alive):', err)
})
process.on('unhandledRejection', (err) => {
  bootTraceError('unhandledRejection', err)
  console.error('Unhandled rejection (kept alive):', err)
})

bootTrace('process-start')

function showExistingWindow() {
  const win =
    mainWindow && !mainWindow.isDestroyed()
      ? mainWindow
      : BrowserWindow.getAllWindows().find((w) => !w.isDestroyed()) || null
  if (!win) {
    // The lock holder is alive but has no window (stuck boot) — this click is
    // silently swallowed from the user's point of view, so record it.
    bootTraceError(
      'second-instance-without-window',
      new Error('another EmdadPhone process holds the single-instance lock but shows no window')
    )
    return
  }
  if (win.isMinimized()) win.restore()
  win.show()
  win.setSkipTaskbar(false)
  app.focus({ steal: true })
  win.focus()
  if (process.platform === 'win32') {
    win.moveTop()
    win.setAlwaysOnTop(true)
    win.focus()
    win.setAlwaysOnTop(false)
  }
}

const gotTheLock = app.requestSingleInstanceLock()
bootTrace('single-instance-lock', gotTheLock ? 'acquired' : 'denied - another instance is running, this one exits')
if (!gotTheLock) {
  app.exit(0)
} else {
  try {
    crashReporter.start({ uploadToServer: false })
    bootTrace('local-crash-dumps', app.getPath('crashDumps'))
  } catch (err) {
    bootTraceError('local-crash-dumps', err)
  }
  app.on('second-instance', () => {
    bootTrace('second-instance')
    showExistingWindow()
  })
}

function createWindow() {
  bootTrace('create-window')
  if (mainWindow && !mainWindow.isDestroyed()) {
    bootTrace('create-window-reused')
    showExistingWindow()
    return
  }
  mainWindow = new BrowserWindow({
    width: 400,
    height: 580,
    minWidth: 400,
    minHeight: 580,
    resizable: true,
    frame: false,
    transparent: false,
    backgroundColor: '#121721',
    titleBarStyle: 'hidden',
    webPreferences: {
      preload: path.join(__dirname, '../preload/index.js'),
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: false,
    },
    icon: getResourcePath('logo.png'),
    show: false,
  })

  // Chromium also asks setPermissionCheckHandler; without it getUserMedia
  // fails with NotAllowedError even when Windows microphone access is on.
  const allowMediaPermission = (permission: string, mediaType?: string) => {
    if (permission === 'notifications' || permission === 'mediaKeySystem') return true
    if (permission !== 'media') return false
    return mediaType !== 'video'
  }

  session.defaultSession.setPermissionRequestHandler((_wc, permission, callback, details) => {
    const mediaTypes = details?.mediaTypes || []
    const mediaType = mediaTypes.includes('video') ? 'video' : mediaTypes.includes('audio') ? 'audio' : undefined
    callback(allowMediaPermission(permission, mediaType))
  })
  session.defaultSession.setPermissionCheckHandler((_wc, permission, _origin, details) => {
    return allowMediaPermission(permission, details?.mediaType)
  })
  try {
    addLog('info', `OS microphone access status: ${systemPreferences.getMediaAccessStatus('microphone')}`)
  } catch (err) {
    addLog(
      'info',
      `OS microphone access status unavailable: ${err instanceof Error ? err.message : String(err)}`
    )
  }

  // Dev or production
  bootTrace('window-loading', process.env.ELECTRON_RENDERER_URL || 'file:// renderer/index.html')
  if (process.env.ELECTRON_RENDERER_URL) {
    mainWindow.loadURL(process.env.ELECTRON_RENDERER_URL)
  } else {
    mainWindow.loadFile(path.join(__dirname, '../renderer/index.html'))
  }

  // Each of these is a different way for the user to end up with "nothing".
  const wc = mainWindow.webContents
  wc.on('did-finish-load', () => bootTrace('renderer-did-finish-load'))
  wc.on(
    'did-fail-load',
    (_event, code, description, validatedUrl, isMainFrame) =>
      bootTraceError(
        'renderer-did-fail-load',
        new Error(`code=${code} desc=${description} mainFrame=${isMainFrame} url=${validatedUrl}`)
      )
  )
  let lastRendererRecovery: number | undefined
  wc.on('render-process-gone', (_event, details) => {
    const error = new Error(`reason=${details.reason} exitCode=${details.exitCode}`)
    if (isAppQuitting()) {
      bootTraceError('render-process-gone during shutdown', error)
      return
    }
    const now = Date.now()
    if (bootWindowShown && (lastRendererRecovery === undefined || now - lastRendererRecovery >= 60_000)) {
      lastRendererRecovery = now
      bootTraceError('render-process-gone', error)
      // Let Chromium finish tearing down the crashed renderer before navigating.
      setImmediate(() => {
        if (isAppQuitting() || wc.isDestroyed()) return
        bootTrace('renderer-recovery-reload')
        wc.reload()
      })
      return
    }
    bootTraceFatal(
      'render-process-gone',
      error,
      'صفحهٔ برنامه به‌طور غیرمنتظره بسته شد.'
    )
  })
  wc.on('unresponsive', () => bootTraceError('renderer-unresponsive', new Error('renderer stopped responding')))
  wc.on('responsive', () => bootTrace('renderer-responsive'))
  wc.on('console-message', (_event, level, message, line, sourceId) => {
    if (level !== 3) return // errors only; keep the trail readable
    bootTrace('renderer-error', `${message} (${sourceId}:${line})`)
  })

  bootWatchdogSlow = setTimeout(() => {
    if (bootWindowShown) return
    bootTraceError('window-slow-to-show', new Error(`still not visible after ${BOOT_WINDOW_SLOW_MS / 1000}s`))
  }, BOOT_WINDOW_SLOW_MS)

  bootWatchdogStuck = setTimeout(() => {
    if (bootWindowShown) return
    // The window may exist and be visible without ever emitting ready-to-show.
    if (mainWindow && !mainWindow.isDestroyed() && mainWindow.isVisible()) {
      bootWindowShown = true
      bootTrace('window-visible-without-ready-to-show')
      return
    }
    bootTraceFatal(
      'window-never-shown',
      new Error(`no window visible after ${BOOT_WINDOW_STUCK_MS / 1000}s`),
      'پنجرهٔ برنامه ظاهر نشد.'
    )
  }, BOOT_WINDOW_STUCK_MS)

  mainWindow.once('ready-to-show', () => {
    bootWindowShown = true
    clearBootWatchdogs()
    bootTrace('window-ready-to-show')
    mainWindow?.show()
  })
  mainWindow.on('show', () => {
    bootWindowShown = true
    clearBootWatchdogs()
    bootTrace('window-visible')
  })

  // Initialize IPC
  initIpc(mainWindow)
  bootTrace('ipc-initialized')

  // Built-in ringtone WAVs under userData
  try {
    ensureDefaultRingtones()
    bootTrace('ringtones-ready')
  } catch (err) {
    bootTraceError('ringtones-ready', err)
  }

  // Create tray
  const settings = getSettings()
  if (settings.enableTray) {
    createTray(mainWindow)
    bootTrace('tray-created')
  } else {
    bootTrace('tray-disabled')
  }

  // Keep the app in the tray when only the window is closed.
  mainWindow.on('close', (e) => {
    if (isAppQuitting()) return
    if (settings.minimizeToTray && mainWindow && !mainWindow.isDestroyed()) {
      e.preventDefault()
      mainWindow.hide()
      bootTrace('window-hidden-to-tray')
    }
  })

  mainWindow.on('closed', () => {
    bootTrace('window-closed')
    mainWindow = null
  })

  // Window control IPC
  ipcMain.on('window:minimize', () => mainWindow?.minimize())
  ipcMain.on('window:maximize', () => {
    if (mainWindow?.isMaximized()) {
      mainWindow.unmaximize()
    } else {
      mainWindow?.maximize()
    }
  })
  ipcMain.on('window:close', () => mainWindow?.close())
  ipcMain.on('window:toggle-always-on-top', () => {
    if (mainWindow) {
      const isOnTop = mainWindow.isAlwaysOnTop()
      mainWindow.setAlwaysOnTop(!isOnTop)
    }
  })
}

app.whenReady().then(() => {
  if (!gotTheLock) return

  bootTrace('app-ready')

  try {
    initSettingsStore()
    bootTrace('settings-loaded')

    void applyProxySettings(getSettings().proxy)
    bootTrace('proxy-applying')

    migratePlainSipLogs()
    bootTrace('sip-logs-migrated')

    void syncOperatorAppVersion()

    createWindow()
    bootTrace('startup-complete')

    globalShortcut.register('F2', () => {
      mainWindow?.webContents.send('hotkey:answer')
    })
    globalShortcut.register('F4', () => {
      mainWindow?.webContents.send('hotkey:hangup')
    })
    bootTrace('hotkeys-registered', 'F2 answer, F4 hangup')
  } catch (err) {
    // Before this change a throw here left the app running head-less: no window,
    // no tray, no message — "the app does not open".
    bootTraceFatal('startup', err, 'برنامه در مرحلهٔ راه‌اندازی خطا داد و پنجره‌اش باز نشد.')
  }

  app.on('activate', () => {
    bootTrace('app-activate')
    if (!mainWindow || mainWindow.isDestroyed()) {
      createWindow()
    } else {
      showExistingWindow()
    }
  })
})

app.on('before-quit', () => {
  bootTrace('before-quit')
  // Fire-and-forget unregister; do not block quit
  void stopSipEngine()
  void stopSocketServer()
})

app.on('window-all-closed', () => {
  const settings = getSettings()
  if (settings.enableTray && settings.minimizeToTray && !isAppQuitting()) {
    bootTrace('window-all-closed-kept-alive-by-tray')
    return
  }
  bootTrace('window-all-closed-quitting')
  globalShortcut.unregisterAll()
  destroyTray()
  if (process.platform !== 'darwin') {
    app.quit()
  }
})

app.on('will-quit', () => {
  bootTrace('will-quit')
  globalShortcut.unregisterAll()
  destroyTray()
})

app.on('child-process-gone', (_event, details) => {
  bootTraceError('child-process-gone', new Error(`type=${details.type} reason=${details.reason} exitCode=${details.exitCode}`))
})
