import { app, BrowserWindow, globalShortcut, ipcMain, session } from 'electron'
import path from 'path'
import { initIpc, stopSipEngine } from './ipc'
import { createTray, destroyTray, isAppQuitting, getResourcePath } from './tray'
import { getSettings, initSettingsStore } from './store'
import { ensureDefaultRingtones, migratePlainSipLogs } from './ringtone'
import { syncOperatorAppVersion } from './operatorMetrics'
import { stopSocketServer } from './socketServer'

let mainWindow: BrowserWindow | null = null

// Match electron-builder appId so Windows treats shortcut + running app as one
if (process.platform === 'win32') {
  app.setAppUserModelId('com.emdadphone.app')
}

function showExistingWindow() {
  const win =
    mainWindow && !mainWindow.isDestroyed()
      ? mainWindow
      : BrowserWindow.getAllWindows().find((w) => !w.isDestroyed()) || null
  if (!win) return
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
if (!gotTheLock) {
  app.exit(0)
} else {
  app.on('second-instance', () => {
    showExistingWindow()
  })
}

function createWindow() {
  if (mainWindow && !mainWindow.isDestroyed()) {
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

  // Allow microphone for softphone audio + notifications for incoming-call alerts
  session.defaultSession.setPermissionRequestHandler((_wc, permission, callback) => {
    if (permission === 'media' || permission === 'mediaKeySystem' || permission === 'notifications') {
      callback(true)
      return
    }
    callback(false)
  })

  // Dev or production
  if (process.env.ELECTRON_RENDERER_URL) {
    mainWindow.loadURL(process.env.ELECTRON_RENDERER_URL)
  } else {
    mainWindow.loadFile(path.join(__dirname, '../renderer/index.html'))
  }

  mainWindow.once('ready-to-show', () => {
    mainWindow?.show()
  })

  // Initialize IPC
  initIpc(mainWindow)

  // Built-in ringtone WAVs under userData
  try {
    ensureDefaultRingtones()
  } catch {}

  // Create tray
  const settings = getSettings()
  if (settings.enableTray) {
    createTray(mainWindow)
  }

  // Minimize to tray on close — unless Quit was requested from the tray
  mainWindow.on('close', (e) => {
    if (isAppQuitting()) return
    if (settings.minimizeToTray && mainWindow && !mainWindow.isDestroyed()) {
      e.preventDefault()
      mainWindow.hide()
    }
  })

  mainWindow.on('closed', () => {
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

  // Keep softphone alive if a media packet fails — don't take down SIP registration
  process.on('uncaughtException', (err) => {
    console.error('Uncaught exception (kept alive):', err)
  })
  process.on('unhandledRejection', (err) => {
    console.error('Unhandled rejection (kept alive):', err)
  })

  initSettingsStore()
  migratePlainSipLogs()
  void syncOperatorAppVersion()

  createWindow()

  globalShortcut.register('F2', () => {
    mainWindow?.webContents.send('hotkey:answer')
  })
  globalShortcut.register('F4', () => {
    mainWindow?.webContents.send('hotkey:hangup')
  })

  app.on('activate', () => {
    if (!mainWindow || mainWindow.isDestroyed()) {
      createWindow()
    } else {
      showExistingWindow()
    }
  })
})

app.on('before-quit', () => {
  // Fire-and-forget unregister; do not block quit
  void stopSipEngine()
  void stopSocketServer()
})

app.on('window-all-closed', () => {
  const settings = getSettings()
  if (settings.enableTray && settings.minimizeToTray && !isAppQuitting()) {
    return
  }
  globalShortcut.unregisterAll()
  destroyTray()
  if (process.platform !== 'darwin') {
    app.quit()
  }
})

app.on('will-quit', () => {
  globalShortcut.unregisterAll()
  destroyTray()
})
