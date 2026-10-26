import fs from 'fs'
import path from 'path'
import { execFile, spawn } from 'child_process'
import { promisify } from 'util'

const execFileAsync = promisify(execFile)

/**
 * Chrome 142+ / Edge 143+ "Local Network Access" (LNA) gate:
 * https://emdad.rcs.ir (public HTTPS) may not connect to the loopback
 * socket server (https://127.0.0.1:3921) unless the origin is pre-authorized.
 * We write the enterprise policy `LocalNetworkAccessAllowedForUrls` under HKCU
 * (honored on non-managed machines, no admin rights / no UAC needed).
 * This is a PERMISSION gate — certificate trust is handled elsewhere.
 */

// Primary site origin allowed to reach the local socket. Keep this as the
// single source of truth; override/add extras via env LNA_ALLOWED_ORIGINS
// (comma-separated) if needed.
const PRIMARY_LNA_ORIGIN = 'https://emdad.rcs.ir'

// Add localhost/dev origins here when testing the web app locally, e.g.:
// 'http://localhost:5173', 'https://localhost:5173'
const DEV_LNA_ORIGINS: string[] = []

function lnaAllowedOrigins(): string[] {
  const fromEnv = String(process.env.LNA_ALLOWED_ORIGINS || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
  return [...new Set([PRIMARY_LNA_ORIGIN, ...DEV_LNA_ORIGINS, ...fromEnv])]
}

const POLICY_KEY_CHROME =
  'HKCU\\SOFTWARE\\Policies\\Google\\Chrome\\LocalNetworkAccessAllowedForUrls'
const POLICY_KEY_EDGE =
  'HKCU\\SOFTWARE\\Policies\\Microsoft\\Edge\\LocalNetworkAccessAllowedForUrls'

type RegValue = { name: string; data: string }

/** Reads REG_SZ values under a policy key; [] when the key does not exist. */
async function queryPolicyValues(key: string): Promise<RegValue[]> {
  try {
    const { stdout } = await execFileAsync('reg.exe', ['query', key], {
      windowsHide: true,
      timeout: 10000,
    })
    const values: RegValue[] = []
    for (const raw of stdout.split(/\r?\n/)) {
      const m = raw.match(/^\s+(\S+)\s+REG_[A-Z_]+_SZ\s+(.+)$/i)
      if (m) values.push({ name: m[1], data: m[2].trim() })
    }
    return values
  } catch {
    // Key missing (reg.exe exits non-zero) — that simply means "not configured"
    return []
  }
}

function nextValueName(existing: RegValue[]): string {
  let max = 0
  for (const v of existing) {
    const n = Number(v.name)
    if (Number.isInteger(n) && n > max) max = n
  }
  return String(max + 1)
}

/** Ensures all target origins are present under one browser's policy key. */
async function ensureOrigins(key: string): Promise<{
  ok: boolean
  updated: boolean
  alreadyPresent: boolean
  error?: string
}> {
  const origins = lnaAllowedOrigins()
  const existing = await queryPolicyValues(key)
  const present = new Set(existing.map((v) => v.data))
  const missing = origins.filter((o) => !present.has(o))
  if (missing.length === 0) {
    return { ok: true, updated: false, alreadyPresent: true }
  }
  let values = existing
  for (const origin of missing) {
    const name = nextValueName(values)
    try {
      await execFileAsync(
        'reg.exe',
        ['add', key, '/v', name, '/t', 'REG_SZ', '/d', origin, '/f'],
        { windowsHide: true, timeout: 10000 }
      )
      values = [...values, { name, data: origin }]
    } catch (err) {
      return {
        ok: false,
        updated: false,
        alreadyPresent: false,
        error: err instanceof Error ? err.message : String(err),
      }
    }
  }
  return { ok: true, updated: true, alreadyPresent: false }
}

/**
 * Checks whether the site origin is already pre-authorized for LNA
 * in Chrome and/or Edge (HKCU policy keys).
 */
export async function isLocalNetworkAccessConfigured(): Promise<{
  chrome: boolean
  edge: boolean
  detail?: string
}> {
  try {
    const [chromeValues, edgeValues] = await Promise.all([
      queryPolicyValues(POLICY_KEY_CHROME),
      queryPolicyValues(POLICY_KEY_EDGE),
    ])
    const origins = new Set(lnaAllowedOrigins())
    const chrome = chromeValues.some((v) => origins.has(v.data))
    const edge = edgeValues.some((v) => origins.has(v.data))
    return {
      chrome,
      edge,
      detail:
        chrome && edge
          ? 'Chrome and Edge are pre-authorized'
          : chrome
            ? 'Chrome pre-authorized, Edge missing'
            : edge
              ? 'Edge pre-authorized, Chrome missing'
              : 'Not configured',
    }
  } catch (err) {
    return {
      chrome: false,
      edge: false,
      detail: err instanceof Error ? err.message : String(err),
    }
  }
}

/**
 * Pre-authorizes https://emdad.rcs.ir (plus dev/env origins) for Local Network
 * Access in Chrome and Edge by writing HKCU enterprise policies.
 * No admin rights required. Idempotent — never duplicates registry values.
 * Browsers must be fully restarted for the policy to take effect.
 */
export async function enableLocalNetworkAccess(): Promise<{
  success: boolean
  chromeUpdated: boolean
  edgeUpdated: boolean
  message?: string
  error?: string
}> {
  try {
    const chrome = await ensureOrigins(POLICY_KEY_CHROME)
    const edge = await ensureOrigins(POLICY_KEY_EDGE)

    const errors: string[] = []
    if (!chrome.ok) errors.push(`Chrome: ${chrome.error}`)
    if (!edge.ok) errors.push(`Edge: ${edge.error}`)

    // Success when at least one browser got the policy (the other may be absent)
    const anyOk = chrome.ok || edge.ok
    if (!anyOk) {
      return {
        success: false,
        chromeUpdated: false,
        edgeUpdated: false,
        error: errors.join('; ') || 'Could not write browser policies to HKCU registry',
      }
    }

    const nothingNew = chrome.alreadyPresent && edge.alreadyPresent
    let message: string
    if (errors.length > 0) {
      message = `${errors.join('; ')} — the other browser was configured.`
    } else if (nothingNew) {
      message =
        'Chrome/Edge are already pre-authorized. Restart the browser(s) if the socket is still blocked.'
    } else {
      message =
        'Chrome/Edge local network access policy written. Fully restart the browser(s), then reload emdad.rcs.ir and reconnect.'
    }
    return {
      success: true,
      chromeUpdated: chrome.ok,
      edgeUpdated: edge.ok,
      message,
    }
  } catch (err) {
    return {
      success: false,
      chromeUpdated: false,
      edgeUpdated: false,
      error: err instanceof Error ? err.message : String(err),
    }
  }
}

function findBrowserExe(rootDirName: string, exeName: string): string | null {
  const candidates = [
    path.join(process.env['ProgramFiles'] || 'C:\\Program Files', rootDirName, exeName),
    path.join(
      process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)',
      rootDirName,
      exeName
    ),
    path.join(process.env.LOCALAPPDATA || '', rootDirName, exeName),
  ]
  for (const exe of candidates) {
    if (exe && fs.existsSync(exe)) return exe
  }
  return null
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

async function restartBrowser(
  exeName: string,
  rootDirName: string,
  displayName: string
): Promise<{
  success: boolean
  killed: boolean
  launched: boolean
  exePath?: string
  error?: string
  message?: string
}> {
  try {
    const exe = findBrowserExe(rootDirName, exeName)
    if (!exe) {
      return {
        success: false,
        killed: false,
        launched: false,
        error: `${exeName} not found. Is ${displayName} installed?`,
      }
    }

    let killed = false
    try {
      await execFileAsync('taskkill.exe', ['/IM', exeName, '/F', '/T'], {
        windowsHide: true,
        timeout: 15000,
      })
      killed = true
    } catch (err) {
      // taskkill exits non-zero when no process was running — that is fine
      const message = err instanceof Error ? err.message : String(err)
      killed = /SUCCESS/i.test(message) || /pid/i.test(message)
    }

    // Give Windows a moment to release profile locks
    await sleep(1200)

    spawn(exe, [], {
      detached: true,
      stdio: 'ignore',
      windowsHide: false,
    }).unref()

    return {
      success: true,
      killed,
      launched: true,
      exePath: exe,
      message: `${displayName} was quit and reopened. Unsaved tabs may have been lost. Wait a few seconds, then reload emdad.rcs.ir and reconnect the socket.`,
    }
  } catch (err) {
    return {
      success: false,
      killed: false,
      launched: false,
      error: err instanceof Error ? err.message : String(err),
    }
  }
}

/**
 * Force-quit all Chrome processes, then launch Chrome again.
 * Unsaved tabs/forms may be lost — caller should confirm with the user.
 */
export function restartChrome(): Promise<{
  success: boolean
  killed: boolean
  launched: boolean
  exePath?: string
  error?: string
  message?: string
}> {
  return restartBrowser('chrome.exe', path.join('Google', 'Chrome', 'Application'), 'Chrome')
}

/**
 * Force-quit all Edge processes, then launch Edge again.
 * Unsaved tabs/forms may be lost — caller should confirm with the user.
 */
export function restartEdge(): Promise<{
  success: boolean
  killed: boolean
  launched: boolean
  exePath?: string
  error?: string
  message?: string
}> {
  return restartBrowser('msedge.exe', path.join('Microsoft', 'Edge', 'Application'), 'Edge')
}
