import { app, dialog, shell } from 'electron'
import fs from 'fs'
import os from 'os'
import path from 'path'

/**
 * Plain-text boot trail for the main process.
 *
 * Unlike the SIP logs under `logs/` (encrypted, needs the developer key), this
 * file is readable with Notepad on a machine where the app never opened a
 * window — which is exactly when it is needed. Every boot stage is appended
 * before the next one runs, so the last line shows where startup stopped.
 *
 * Location: `%APPDATA%\emdadphone\startup-trace.log`
 */
const TRACE_FILE = 'startup-trace.log'
/** Rotate once the trail outgrows this; keep the tail so the current boot survives. */
const MAX_BYTES = 512 * 1024
const KEEP_BYTES = 256 * 1024

let headerWritten = false
let fatalDialogShown = false

function appName(): string {
  try {
    return app.getName() || 'emdadphone'
  } catch {
    return 'emdadphone'
  }
}

/** `app.getPath('userData')` can throw this early; fall back to the same folder by hand. */
function fallbackUserDataDir(): string {
  const home = os.homedir()
  if (process.platform === 'win32') {
    return path.join(process.env.APPDATA || path.join(home, 'AppData', 'Roaming'), appName())
  }
  if (process.platform === 'darwin') {
    return path.join(home, 'Library', 'Application Support', appName())
  }
  return path.join(process.env.XDG_CONFIG_HOME || path.join(home, '.config'), appName())
}

export function getBootTracePath(): string {
  let dir = ''
  try {
    dir = app.getPath('userData')
  } catch {
    dir = ''
  }
  if (!dir) dir = fallbackUserDataDir()
  return path.join(dir, TRACE_FILE)
}

function stamp(): string {
  const d = new Date()
  const pad = (n: number, width = 2) => String(n).padStart(width, '0')
  return (
    `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ` +
    `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}.${pad(d.getMilliseconds(), 3)}`
  )
}

function rotateIfNeeded(file: string): void {
  try {
    const size = fs.statSync(file).size
    if (size <= MAX_BYTES) return
    const fd = fs.openSync(file, 'r')
    try {
      const start = Math.max(0, size - KEEP_BYTES)
      const buffer = Buffer.alloc(size - start)
      fs.readSync(fd, buffer, 0, buffer.length, start)
      let cut = buffer.indexOf(0x0a)
      cut = cut >= 0 && cut + 1 < buffer.length ? cut + 1 : 0
      fs.writeFileSync(file, buffer.subarray(cut), 'utf8')
    } finally {
      fs.closeSync(fd)
    }
  } catch {
    /* a broken trail is still better than a crash here */
  }
}

function append(line: string): void {
  const file = getBootTracePath()
  try {
    const dir = path.dirname(file)
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true })
    rotateIfNeeded(file)
    // UTF-8 BOM so Notepad and Windows PowerShell (5.1, no BOM = ANSI) read the
    // Persian stage names correctly on a client PC.
    if (!fs.existsSync(file) || fs.statSync(file).size === 0) {
      fs.writeFileSync(file, Buffer.from([0xef, 0xbb, 0xbf]))
    }
    fs.appendFileSync(file, `${line}\n`, 'utf8')
  } catch (err) {
    // Last resort: visible when the exe is started from a terminal.
    console.error('[bootTrace] could not write', file, err)
  }
}

function writeHeader(): void {
  const lines: string[] = []
  lines.push('')
  lines.push(`===== boot ${stamp()}  pid ${process.pid} =====`)
  lines.push(
    `app=${safe(() => app.getVersion())} electron=${process.versions.electron} chrome=${process.versions.chrome} node=${process.versions.node}`
  )
  lines.push(
    `platform=${process.platform} arch=${process.arch} os=${safe(() => `${os.type()} ${os.release()}`)} ` +
      `packaged=${app.isPackaged} portable=${Boolean(process.env.PORTABLE_EXECUTABLE_DIR)}`
  )
  lines.push(`exe=${safe(() => process.execPath)}`)
  lines.push(`userData=${safe(() => app.getPath('userData'))}`)
  lines.push(`memory free=${Math.round(os.freemem() / 1048576)}MB of ${Math.round(os.totalmem() / 1048576)}MB`)
  const disk = safeDiskFree(path.dirname(getBootTracePath()))
  if (disk) lines.push(`disk free (userData drive)=${disk}MB`)
  // Windows "N" editions ship without the Media Feature Pack; Chromium dies at
  // launch there and the user only sees "nothing happens".
  if (process.platform === 'win32') {
    const root = process.env.SystemRoot || 'C:\\Windows'
    const mfplat = path.join(root, 'System32', 'mfplat.dll')
    lines.push(
      `mfplat.dll=${fs.existsSync(mfplat) ? 'ok' : 'MISSING - Windows N edition needs the Media Feature Pack'}`
    )
  }
  lines.push(`argv=${process.argv.map((a) => `"${a}"`).join(' ')}`)
  append(lines.join('\n'))
}

function safe(read: () => string): string {
  try {
    return read()
  } catch (err) {
    return `unavailable (${err instanceof Error ? err.message : String(err)})`
  }
}

function safeDiskFree(dir: string): string {
  try {
    const stat = fs.statfsSync ? fs.statfsSync(dir) : null
    if (!stat) return ''
    return String(Math.round((stat.bavail * stat.bsize) / 1048576))
  } catch {
    return ''
  }
}

/** Record one startup stage. Always safe: never throws into the caller. */
export function bootTrace(stage: string, detail?: string): void {
  try {
    if (!headerWritten) {
      headerWritten = true
      writeHeader()
    }
    const line = `${stamp()} | ${stage}${detail ? ` | ${detail}` : ''}`
    append(line)
    console.log(`[boot] ${line}`)
  } catch (err) {
    console.error('[bootTrace] failed', err)
  }
}

/** Record a failure in the trail only (app keeps running). */
export function bootTraceError(context: string, err: unknown): void {
  const message = err instanceof Error ? err.stack || err.message : String(err)
  // Keep the trail ASCII-only and single-line: it is read with Notepad on a PC
  // where nothing else works.
  bootTrace(`ERROR ${context}`, String(message).replace(/\s*\r?\n\s*/g, ' <- '))
}

/**
 * Record a failure and, once per launch, show a native error dialog with the
 * trail path. This is what turns "the app does not open" into a message that
 * names the stage and the file to send back.
 */
export function bootTraceFatal(context: string, err: unknown, userMessage?: string): void {
  bootTraceError(context, err)
  if (fatalDialogShown) return
  // In `npm run dev` a window can legitimately take minutes (vite cold build),
  // so a modal would be a false alarm — the trail and the console are enough.
  if (!app.isPackaged) return
  fatalDialogShown = true
  const file = getBootTracePath()
  const detail = err instanceof Error ? err.message : String(err)
  const content =
    `${userMessage || 'EmdadPhone نتوانست درست بالا بیاید.'}\n\n` +
    `مرحله: ${context}\n` +
    `خطا: ${detail}\n\n` +
    `گزارش راه‌اندازی (برای ارسال برای پشتیبانی):\n${file}`
  const show = () => {
    try {
      dialog.showErrorBox('امدادفون - خطای اجرای برنامه', content)
    } catch (dialogErr) {
      console.error('[boot] error dialog failed', dialogErr)
    }
  }
  try {
    if (app.isReady()) show()
    else void app.whenReady().then(show).catch(() => {})
  } catch {
    /* dialog is best-effort; the trail is the durable record */
  }
}

export interface BootTraceTail {
  path: string
  exists: boolean
  lines: string[]
}

export function readBootTraceTail(maxLines = 200): BootTraceTail {
  const file = getBootTracePath()
  try {
    if (!fs.existsSync(file)) return { path: file, exists: false, lines: [] }
    const lines = fs
      .readFileSync(file, 'utf8')
      .replace(/^\uFEFF/, '')
      .split(/\r?\n/)
      .filter((line) => line.length > 0)
    return { path: file, exists: true, lines: lines.slice(-Math.max(1, maxLines)) }
  } catch (err) {
    return { path: file, exists: false, lines: [`(خواندن فایل ممکن نشد) ${err instanceof Error ? err.message : String(err)}`] }
  }
}

/** Reveal the trail in Explorer / Finder so an operator can just send the file. */
export async function openBootTraceFile(): Promise<boolean> {
  try {
    const file = getBootTracePath()
    if (fs.existsSync(file)) {
      shell.showItemInFolder(file)
      return true
    }
    return (await shell.openPath(path.dirname(file))) === ''
  } catch {
    return false
  }
}
