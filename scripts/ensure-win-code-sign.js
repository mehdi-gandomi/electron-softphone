/**
 * Pre-extract electron-builder's winCodeSign cache on Windows without
 * requiring symlink privilege (Developer Mode / Admin).
 *
 * 7-Zip fails exit=2 on two unused darwin .dylib symlinks; the Windows
 * tools (rcedit, signtool) still extract. Once the folder exists,
 * `app-builder download-artifact --name winCodeSign` reuses it and
 * signAndEditExecutable can keep embedding the app icon into the .exe.
 */
const { spawnSync } = require('child_process')
const fs = require('fs')
const https = require('https')
const http = require('http')
const path = require('path')
const { URL } = require('url')

const VERSION = '2.6.0'
const DIR_NAME = `winCodeSign-${VERSION}`
const ARCHIVE_URL =
  `https://github.com/electron-userland/electron-builder-binaries/releases/download/${DIR_NAME}/${DIR_NAME}.7z`

const PLACEHOLDER_LINKS = [
  path.join('darwin', '10.12', 'lib', 'libcrypto.dylib'),
  path.join('darwin', '10.12', 'lib', 'libssl.dylib'),
]

function cacheRoot() {
  const base =
    process.env.ELECTRON_BUILDER_CACHE ||
    path.join(process.env.LOCALAPPDATA || '', 'electron-builder', 'Cache')
  return path.join(base, 'winCodeSign')
}

function find7za() {
  try {
    return require('7zip-bin').path7za
  } catch {
    return ''
  }
}

function download(url, dest) {
  return new Promise((resolve, reject) => {
    const file = fs.createWriteStream(dest)
    const get = (currentUrl, redirectsLeft) => {
      const lib = currentUrl.startsWith('https') ? https : http
      const req = lib.get(currentUrl, (res) => {
        if (
          res.statusCode &&
          res.statusCode >= 300 &&
          res.statusCode < 400 &&
          res.headers.location &&
          redirectsLeft > 0
        ) {
          res.resume()
          const next = new URL(res.headers.location, currentUrl).toString()
          get(next, redirectsLeft - 1)
          return
        }
        if (res.statusCode !== 200) {
          file.close()
          fs.unlink(dest, () => {})
          reject(new Error(`Download failed HTTP ${res.statusCode} for ${currentUrl}`))
          return
        }
        res.pipe(file)
        file.on('finish', () => file.close(() => resolve()))
      })
      req.on('error', (err) => {
        file.close()
        fs.unlink(dest, () => {})
        reject(err)
      })
    }
    get(url, 5)
  })
}

function cacheLooksReady(dir) {
  return (
    fs.existsSync(path.join(dir, 'rcedit-x64.exe')) ||
    fs.existsSync(path.join(dir, 'windows-10', 'x64', 'signtool.exe'))
  )
}

function ensurePlaceholders(dir) {
  for (const rel of PLACEHOLDER_LINKS) {
    const full = path.join(dir, rel)
    if (fs.existsSync(full)) continue
    fs.mkdirSync(path.dirname(full), { recursive: true })
    fs.writeFileSync(full, '')
  }
}

async function ensureWinCodeSign() {
  if (process.platform !== 'win32') return { skipped: true }

  const root = cacheRoot()
  const dir = path.join(root, DIR_NAME)
  const archive = path.join(root, `${DIR_NAME}.7z`)

  fs.mkdirSync(root, { recursive: true })

  if (cacheLooksReady(dir)) {
    ensurePlaceholders(dir)
    console.log(`[winCodeSign] cache ready: ${dir}`)
    return { ready: true, dir }
  }

  if (fs.existsSync(dir)) {
    fs.rmSync(dir, { recursive: true, force: true })
  }

  if (!fs.existsSync(archive) || fs.statSync(archive).size < 1000) {
    console.log(`[winCodeSign] downloading ${ARCHIVE_URL}`)
    await download(ARCHIVE_URL, archive)
  }

  const seven = find7za()
  if (!seven || !fs.existsSync(seven)) {
    throw new Error('7za.exe not found (package 7zip-bin). Run npm install first.')
  }

  console.log(`[winCodeSign] extracting (symlink errors on darwin libs are OK)...`)
  const result = spawnSync(seven, ['x', '-bd', archive, `-o${dir}`], {
    encoding: 'utf8',
    windowsHide: true,
  })
  // Exit 2 = warnings/errors on some items (darwin symlinks). Still usable on Windows.
  if (result.status !== 0 && result.status !== 2) {
    throw new Error(
      `7za extract failed (exit ${result.status}): ${result.stderr || result.stdout || ''}`
    )
  }

  ensurePlaceholders(dir)

  if (!cacheLooksReady(dir)) {
    throw new Error(`winCodeSign extract incomplete; missing rcedit under ${dir}`)
  }

  console.log(`[winCodeSign] primed: ${dir}`)
  return { ready: true, dir }
}

module.exports = { ensureWinCodeSign }

if (require.main === module) {
  ensureWinCodeSign()
    .then(() => process.exit(0))
    .catch((err) => {
      console.error(err.message || err)
      process.exit(1)
    })
}
