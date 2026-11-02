import { app } from 'electron'
import fs from 'fs'
import path from 'path'
import type { AppSettings, ProxyScheme, ProxySettings, SipAccount } from '../shared/types'
import { getBuildIntegrationDefaults } from '../shared/buildConfig'
import { decryptUtf8, encryptUtf8 } from './secretBox'

// File names keep their VoxPhone-era spelling on purpose. They are the single
// source of truth for accounts/settings, and every released build only knows
// these names: renaming them would leave a stale copy behind and a reinstall of
// an older setup exe (or a settings change made there) would then be silently
// ignored on the next upgrade. Only display/wire labels were rebranded.
const PLAIN_FILE = 'voxphone-settings.json'
const ENC_FILE = 'voxphone-settings.enc'

const buildDefaults = getBuildIntegrationDefaults()

const PROXY_SCHEMES: ProxyScheme[] = ['http', 'https', 'socks4', 'socks5']

const defaultProxy: ProxySettings = {
  enabled: false,
  scheme: 'http',
  host: '',
  port: 0,
  bypass: '',
  bypassLocal: true,
}

const defaults: AppSettings = {
  accounts: [],
  activeAccountId: '',
  locale: 'fa',
  ringtonePath: '',
  ringtonePreset: 'classic',
  ringtoneVolume: 0.7,
  micVolume: 1,
  speakerVolume: 1,
  inputDevice: '',
  outputDevice: '',
  dndEnabled: false,
  blacklistEnabled: true,
  callForwardEnabled: false,
  callForwardNumber: '',
  autoAnswer: false,
  autoAnswerDelay: 0,
  autoRecordCalls: true,
  recordingStereo: false,
  recordingPath: '',
  enableLogging: false,
  enableTray: true,
  minimizeToTray: true,
  hotkeys: {
    answer: 'F2',
    hangup: 'F4',
    toggleMute: 'Ctrl+M',
  },
  apiIntegration: buildDefaults.apiIntegration,
  screenPop: buildDefaults.screenPop,
  socketServer: buildDefaults.socketServer,
  proxy: { ...defaultProxy },
  developerOverrides: false,
  shiftCheckIntervalMinutes: 10,
  userAccess: {
    status: 'needs_login',
    profile: null,
    selectedExtensionId: '',
    reservedExtension: null,
  },
  latestShiftLookup: null,
  authSession: null,
}

let memory: AppSettings = structuredClone(defaults)
let loadedFromDisk = false

function userDataDir(): string {
  return app.getPath('userData')
}

function encPath(): string {
  return path.join(userDataDir(), ENC_FILE)
}

function plainPath(): string {
  return path.join(userDataDir(), PLAIN_FILE)
}

export function accountOrigin(account: SipAccount): 'login' | 'manual' {
  if (account.origin === 'login' || account.origin === 'manual') return account.origin
  return String(account.id || '').startsWith('ext-') ? 'login' : 'manual'
}

export function isLoginOriginAccount(account: SipAccount): boolean {
  return accountOrigin(account) === 'login'
}

function migrateAccounts(accounts: SipAccount[] | undefined): SipAccount[] {
  if (!Array.isArray(accounts)) return []
  return accounts.map((account) => ({
    ...account,
    origin: accountOrigin(account),
  }))
}

function persist(): void {
  if (!app.isReady()) return
  try {
    const dir = userDataDir()
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true })
    const blob = encryptUtf8(JSON.stringify(memory))
    const tmp = `${encPath()}.tmp`
    fs.writeFileSync(tmp, blob)
    try {
      fs.renameSync(tmp, encPath())
    } catch {
      fs.copyFileSync(tmp, encPath())
      try {
        fs.unlinkSync(tmp)
      } catch {
        /* ignore */
      }
    }
  } catch (err) {
    console.error('[settings] persist failed', err)
  }
}

function readPlainJson(file: string): Partial<AppSettings> | null {
  try {
    if (!fs.existsSync(file)) return null
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8')) as unknown
    if (!parsed || typeof parsed !== 'object') return null
    return parsed as Partial<AppSettings>
  } catch {
    return null
  }
}

function loadFromDisk(): AppSettings {
  const next = structuredClone(defaults)
  let source: Partial<AppSettings> | null = null

  try {
    if (fs.existsSync(encPath())) {
      const plain = decryptUtf8(fs.readFileSync(encPath()))
      source = JSON.parse(plain) as Partial<AppSettings>
    }
  } catch (err) {
    console.error('[settings] encrypted store unreadable, trying plaintext', err)
  }

  if (!source) {
    source = readPlainJson(plainPath())
  }

  if (source) {
    Object.assign(next, source)
  }

  next.accounts = migrateAccounts(next.accounts)
  normalizeInPlace(next)
  return next
}

function deletePlaintextSettings(): void {
  try {
    if (fs.existsSync(plainPath())) {
      fs.unlinkSync(plainPath())
    }
  } catch {
    /* ignore */
  }
}

function normalizeProxy(proxy: ProxySettings | undefined): ProxySettings {
  if (!proxy || typeof proxy !== 'object') return { ...defaultProxy }
  const scheme = PROXY_SCHEMES.includes(proxy.scheme) ? proxy.scheme : defaultProxy.scheme
  const port = Number(proxy.port)
  return {
    enabled: Boolean(proxy.enabled),
    scheme,
    host: String(proxy.host || '').trim(),
    port: Number.isFinite(port) && port > 0 ? Math.min(65535, Math.floor(port)) : 0,
    bypass: String(proxy.bypass || ''),
    bypassLocal: proxy.bypassLocal !== false,
  }
}

function applyBuildIntegrationsTo(settings: AppSettings): void {
  const fromBuild = getBuildIntegrationDefaults()
  settings.apiIntegration = fromBuild.apiIntegration
  settings.screenPop = fromBuild.screenPop
  settings.socketServer = fromBuild.socketServer
}

function normalizeInPlace(settings: AppSettings): void {
  if (!settings.locale) settings.locale = 'fa'
  if (!settings.screenPop) settings.screenPop = getBuildIntegrationDefaults().screenPop
  if (!settings.socketServer) settings.socketServer = getBuildIntegrationDefaults().socketServer
  settings.proxy = normalizeProxy(settings.proxy)
  if (typeof settings.developerOverrides !== 'boolean') settings.developerOverrides = false
  {
    const mins = Number(settings.shiftCheckIntervalMinutes)
    if (!Number.isFinite(mins) || mins < 1) {
      settings.shiftCheckIntervalMinutes = 10
    } else {
      settings.shiftCheckIntervalMinutes = Math.min(1440, Math.floor(mins))
    }
  }
  if (!settings.userAccess) {
    settings.userAccess = {
      status: 'needs_login',
      profile: null,
      selectedExtensionId: '',
      reservedExtension: null,
    }
  } else if (typeof settings.userAccess.selectedExtensionId !== 'string') {
    settings.userAccess.selectedExtensionId = ''
  }
  if (settings.userAccess && typeof settings.userAccess.reservedExtension === 'undefined') {
    settings.userAccess.reservedExtension = null
  }
  if (typeof settings.latestShiftLookup === 'undefined') settings.latestShiftLookup = null
  if (typeof settings.authSession === 'undefined') settings.authSession = null
  if (typeof settings.autoRecordCalls !== 'boolean') settings.autoRecordCalls = true
  if (typeof settings.blacklistEnabled !== 'boolean') settings.blacklistEnabled = true
  if (typeof settings.recordingStereo !== 'boolean') settings.recordingStereo = false
  if (typeof settings.recordingPath !== 'string') settings.recordingPath = ''
  if (typeof settings.micVolume !== 'number' || settings.micVolume === 0.8) settings.micVolume = 1
  if (typeof settings.speakerVolume !== 'number' || settings.speakerVolume === 0.8) {
    settings.speakerVolume = 1
  }
  if (settings.locale !== 'fa' && settings.locale !== 'en') settings.locale = 'fa'
  settings.accounts = migrateAccounts(settings.accounts)

  if (!settings.developerOverrides) {
    applyBuildIntegrationsTo(settings)
  }
}

function ensureLoaded(): void {
  if (loadedFromDisk) return
  if (!app.isReady()) {
    memory = structuredClone(defaults)
    return
  }
  memory = loadFromDisk()
  loadedFromDisk = true
  persist()
  if (fs.existsSync(encPath())) {
    deletePlaintextSettings()
  }
}

export function initSettingsStore(): void {
  ensureLoaded()
}

export function getSettings(): AppSettings {
  ensureLoaded()
  normalizeInPlace(memory)
  return memory
}

export function getSettingsForRenderer(developerUnlocked: boolean): AppSettings {
  const settings = structuredClone(getSettings())
  if (settings.userAccess?.reservedExtension) {
    settings.userAccess.reservedExtension = {
      ...settings.userAccess.reservedExtension,
      password: '',
    }
  }
  if (!developerUnlocked) {
    settings.recordingPath = ''
  }
  return settings
}

export function resetToBuildDefaults(): AppSettings {
  ensureLoaded()
  memory.developerOverrides = false
  applyBuildIntegrationsTo(memory)
  persist()
  return getSettings()
}

export function markDeveloperOverrides(): void {
  ensureLoaded()
  memory.developerOverrides = true
  persist()
}

export function getSetting<K extends keyof AppSettings>(key: K): AppSettings[K] {
  return getSettings()[key]
}

export function setSetting<K extends keyof AppSettings>(key: K, value: AppSettings[K]): void {
  ensureLoaded()
  memory[key] = value
  if (key === 'accounts') {
    memory.accounts = migrateAccounts(memory.accounts)
  }
  persist()
}

export function addAccount(account: SipAccount): void {
  ensureLoaded()
  const next = {
    ...account,
    origin: account.origin || 'manual',
  }
  memory.accounts.push(next)
  persist()
}

export function updateAccount(id: string, updates: Partial<SipAccount>): void {
  ensureLoaded()
  const idx = memory.accounts.findIndex((a) => a.id === id)
  if (idx !== -1) {
    const origin = accountOrigin(memory.accounts[idx])
    memory.accounts[idx] = { ...memory.accounts[idx], ...updates, origin }
    persist()
  }
}

export function removeAccount(id: string): boolean {
  ensureLoaded()
  const account = memory.accounts.find((a) => a.id === id)
  if (!account) return false
  if (isLoginOriginAccount(account)) return false
  memory.accounts = memory.accounts.filter((a) => a.id !== id)
  persist()
  return true
}

/** Logout / session cleanup may drop login-provisioned accounts. */
export function removeAccountForced(id: string): boolean {
  ensureLoaded()
  const before = memory.accounts.length
  memory.accounts = memory.accounts.filter((a) => a.id !== id)
  if (memory.accounts.length === before) return false
  persist()
  return true
}

export function removeLoginOriginAccounts(): string[] {
  ensureLoaded()
  const removed = memory.accounts.filter((a) => isLoginOriginAccount(a)).map((a) => a.id)
  if (removed.length === 0) return []
  memory.accounts = memory.accounts.filter((a) => !isLoginOriginAccount(a))
  persist()
  return removed
}

export function clearLoginSessionCache(): void {
  ensureLoaded()
  const removed = new Set(removeLoginOriginAccounts())
  if (removed.has(memory.activeAccountId)) {
    memory.activeAccountId = memory.accounts[0]?.id || ''
  }
  memory.authSession = null
  memory.latestShiftLookup = null
  memory.userAccess = {
    status: 'needs_login',
    profile: null,
    selectedExtensionId: '',
    reservedExtension: null,
  }
  persist()
}

export function getActiveAccount(): SipAccount | undefined {
  const settings = getSettings()
  return (
    settings.accounts.find((a) => a.id === settings.activeAccountId) || settings.accounts[0]
  )
}

export function setActiveAccount(id: string): void {
  setSetting('activeAccountId', id)
}
