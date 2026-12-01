const fs = require('fs')
const crypto = require('crypto')
const path = require('path')

const root = path.join(__dirname, '..')
const version = require(path.join(root, 'package.json')).version
const setupName = `emdadphone-${version}-setup.exe`
const setupPath = path.join(root, 'dist', setupName)
const notesPath = path.join(root, 'release-notes.md')
const outPath = path.join(root, 'dist', 'latest.yml')

if (!fs.existsSync(setupPath)) {
  console.error(`Missing ${setupPath}`)
  process.exit(1)
}

const buf = fs.readFileSync(setupPath)
const sha = crypto.createHash('sha512').update(buf).digest('base64')
const size = buf.length
const notes = fs
  .readFileSync(notesPath, 'utf8')
  .trim()
  .split(/\r?\n/)
  .map((line) => `  ${line}`)
  .join('\n')

const yml = [
  `version: ${version}`,
  'files:',
  `  - url: ${setupName}`,
  `    sha512: ${sha}`,
  `    size: ${size}`,
  `path: ${setupName}`,
  `sha512: ${sha}`,
  'releaseNotes: |',
  notes,
  `releaseDate: '${new Date().toISOString()}'`,
  '',
].join('\n')

fs.writeFileSync(outPath, yml)
console.log(yml)
console.log(`[latest.yml] wrote ${outPath}`)
