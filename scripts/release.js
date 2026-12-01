/**
 * Publish NSIS setup to GitHub Releases.
 * Resolves GH_TOKEN from the environment or `gh auth token` before building.
 */
const { spawnSync } = require('child_process')
const fs = require('fs')
const path = require('path')
const { ensureWinCodeSign } = require('./ensure-win-code-sign')

const root = path.join(__dirname, '..')
const isWin = process.platform === 'win32'

function run(command, args, extraEnv = {}) {
  const result = spawnSync(command, args, {
    cwd: root,
    env: { ...process.env, ...extraEnv },
    stdio: 'inherit',
    windowsHide: true,
  })
  if (result.status !== 0) {
    process.exit(result.status == null ? 1 : result.status)
  }
}

function tryGhToken(ghBin) {
  const result = spawnSync(ghBin, ['auth', 'token'], {
    cwd: root,
    encoding: 'utf8',
    windowsHide: true,
  })
  if (result.status !== 0) return ''
  return String(result.stdout || '').trim()
}

function findGh() {
  const which = spawnSync(isWin ? 'where.exe' : 'which', ['gh'], {
    encoding: 'utf8',
    windowsHide: true,
  })
  const fromPath = String(which.stdout || '')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .find((line) => /\bgh(\.exe)?$/i.test(line))
  if (fromPath && fs.existsSync(fromPath)) return fromPath

  const fallbacks = [
    'C:\\Program Files\\GitHub CLI\\gh.exe',
    path.join(process.env.LOCALAPPDATA || '', 'GitHub CLI', 'gh.exe'),
    path.join(process.env.ProgramFiles || '', 'GitHub CLI', 'gh.exe'),
  ]
  return fallbacks.find((candidate) => candidate && fs.existsSync(candidate)) || ''
}

function resolveToken() {
  const existing = String(process.env.GH_TOKEN || process.env.GITHUB_TOKEN || '').trim()
  if (existing) return existing

  const gh = findGh()
  if (!gh) return ''
  return tryGhToken(gh)
}

const token = resolveToken()
if (!token) {
  console.error(`
GH_TOKEN is not set, so the release cannot be uploaded.

Do this in a NEW PowerShell window (required after installing gh):

  gh auth login
  $env:GH_TOKEN = (gh auth token)
  npm run release

If gh is still not recognized:

  winget install --id GitHub.cli -e --accept-source-agreements --accept-package-agreements

Then close the terminal and open a new one.

Or create a classic PAT with repo scope:
  https://github.com/settings/tokens
  $env:GH_TOKEN = "ghp_..."
`)
  process.exit(1)
}

process.env.GH_TOKEN = token
process.env.GITHUB_TOKEN = token
// No code-signing cert in this project — skip auto-discovery noise.
process.env.CSC_IDENTITY_AUTO_DISCOVERY = 'false'

const tokenEnv = {
  GH_TOKEN: token,
  GITHUB_TOKEN: token,
  CSC_IDENTITY_AUTO_DISCOVERY: 'false',
}

function resolvePackageBin(packageName, binName) {
  const pkgJsonPath = require.resolve(`${packageName}/package.json`)
  const pkg = require(pkgJsonPath)
  const binField = pkg.bin
  const rel =
    typeof binField === 'string'
      ? binField
      : binField && (binField[binName] || binField[packageName])
  if (!rel) {
    throw new Error(`No bin "${binName}" in ${packageName}`)
  }
  return path.join(path.dirname(pkgJsonPath), rel)
}

const electronViteCli = resolvePackageBin('electron-vite', 'electron-vite')
const electronBuilderCli = resolvePackageBin('electron-builder', 'electron-builder')

function packageVersion() {
  return require(path.join(root, 'package.json')).version
}

function publishViaGh() {
  const version = packageVersion()
  const tag = `v${version}`
  const setup = path.join(root, 'dist', `emdadphone-${version}-setup.exe`)
  const blockmap = `${setup}.blockmap`
  const latestYml = path.join(root, 'dist', 'latest.yml')
  const notes = path.join(root, 'release-notes.md')
  const gh = findGh() || 'gh'

  for (const file of [setup, blockmap, latestYml]) {
    if (!fs.existsSync(file)) {
      throw new Error(`Missing build artifact: ${file}`)
    }
  }

  // Always rewrite latest.yml from the setup we just built (avoids stale 1.0.x pointing wrong).
  run(process.execPath, [path.join(root, 'scripts', 'write-latest-yml.js')], tokenEnv)

  const view = spawnSync(gh, ['release', 'view', tag, '--repo', 'mehdi-gandomi/electron-softphone'], {
    cwd: root,
    env: { ...process.env, ...tokenEnv },
    encoding: 'utf8',
    windowsHide: true,
  })

  if (view.status === 0) {
    run(
      gh,
      [
        'release',
        'upload',
        tag,
        '--repo',
        'mehdi-gandomi/electron-softphone',
        '--clobber',
        setup,
        blockmap,
        latestYml,
      ],
      tokenEnv
    )
  } else {
    run(
      gh,
      [
        'release',
        'create',
        tag,
        '--repo',
        'mehdi-gandomi/electron-softphone',
        '--title',
        version,
        '--notes-file',
        notes,
        setup,
        blockmap,
        latestYml,
      ],
      tokenEnv
    )
  }
  console.log(`[release] published ${tag} via gh`)
}

async function main() {
  // Keep signAndEditExecutable on so the EmdadPhone icon is written into the .exe.
  // On machines without symlink rights, prime the winCodeSign cache first.
  if (isWin) {
    await ensureWinCodeSign()
  }

  run(process.execPath, [path.join(root, 'scripts', 'extract-release-notes.js')], tokenEnv)
  run(process.execPath, [electronViteCli, 'build'], tokenEnv)

  const builder = spawnSync(
    process.execPath,
    [
      electronBuilderCli,
      '--win',
      'nsis',
      '--config',
      'electron-builder.yml',
      '--publish',
      'always',
    ],
    {
      cwd: root,
      env: { ...process.env, ...tokenEnv },
      stdio: 'inherit',
      windowsHide: true,
    }
  )

  // electron-builder may leave a stale latest.yml if publish fails mid-upload.
  run(process.execPath, [path.join(root, 'scripts', 'write-latest-yml.js')], tokenEnv)

  if (builder.status === 0) {
    // Force-correct latest.yml on GitHub (in case a previous failed upload left a wrong file).
    const version = packageVersion()
    const gh = findGh() || 'gh'
    spawnSync(
      gh,
      [
        'release',
        'upload',
        `v${version}`,
        '--repo',
        'mehdi-gandomi/electron-softphone',
        '--clobber',
        path.join(root, 'dist', 'latest.yml'),
      ],
      {
        cwd: root,
        env: { ...process.env, ...tokenEnv },
        stdio: 'inherit',
        windowsHide: true,
      }
    )
    return
  }

  console.warn('[release] electron-builder publish failed; uploading artifacts with gh…')
  publishViaGh()
}

main().catch((err) => {
  console.error(err.message || err)
  process.exit(1)
})
