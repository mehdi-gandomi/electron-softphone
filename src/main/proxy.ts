import { session } from 'electron'
import { addLog } from './sip/transport'
import type { ProxySettings } from '../shared/types'

/** Fixed-server rule string for Chromium, or '' when the proxy is unusable. */
export function buildProxyRules(proxy?: ProxySettings | null): string {
  const host = String(proxy?.host || '').trim()
  const port = Number(proxy?.port) || 0
  if (!proxy?.enabled || !host || port <= 0 || port > 65535) return ''
  const scheme = proxy.scheme || 'http'
  return `${scheme}://${host}:${port}`
}

function buildBypassRules(proxy?: ProxySettings | null): string {
  const userBypass = String(proxy?.bypass || '')
    .split(/[;,\n]/)
    .map((entry) => entry.trim())
    .filter(Boolean)
  // The app's own Socket.IO server and the local dev renderer must never
  // traverse the proxy, so loopback is always bypassed.
  const list = ['127.0.0.1', '[::1]', 'localhost', ...userBypass]
  if (proxy?.bypassLocal !== false) list.push('<local>')
  return list.join(';')
}

/**
 * Apply the proxy to the default session so Electron's `net.fetch` (used by the
 * remote API) routes through it.
 * - Manual proxy enabled → fixed_servers.
 * - Disabled/invalid → follow the OS/system proxy (mode 'system'), matching the
 *   browser. (Node's old global fetch ignored the system proxy entirely.)
 */
export async function applyProxySettings(proxy?: ProxySettings | null): Promise<void> {
  try {
    const rules = buildProxyRules(proxy)
    if (!rules) {
      await session.defaultSession.setProxy({ mode: 'system' })
      addLog('info', '[proxy] manual proxy off — following system proxy')
      return
    }
    const proxyBypassRules = buildBypassRules(proxy)
    await session.defaultSession.setProxy({
      mode: 'fixed_servers',
      proxyRules: rules,
      proxyBypassRules,
    })
    addLog('info', `[proxy] enabled ${rules} bypass=${proxyBypassRules}`)
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    addLog('error', `[proxy] apply failed: ${message}`)
  }
}
