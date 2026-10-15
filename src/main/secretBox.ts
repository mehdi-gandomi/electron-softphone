import { safeStorage } from 'electron'
import crypto from 'crypto'
import { getBuildDeveloperKey } from '../shared/buildConfig'

const SETTINGS_SALT = 'emdadphone-settings-v1'
const LOGS_SALT = 'emdadphone-logs-v1'

function scryptKey(salt: string): Buffer {
  return crypto.scryptSync(getBuildDeveloperKey(), salt, 32)
}

/** Binary blob: S1 + safeStorage ciphertext, or A1 + iv(12) + tag(16) + ciphertext */
export function encryptUtf8(plain: string): Buffer {
  if (safeStorage.isEncryptionAvailable()) {
    return Buffer.concat([Buffer.from('S1'), safeStorage.encryptString(plain)])
  }
  return aesGcmSeal(plain, scryptKey(SETTINGS_SALT), 'A1')
}

export function decryptUtf8(blob: Buffer): string {
  if (blob.length < 2) throw new Error('empty secret blob')
  const mag = blob.subarray(0, 2).toString('utf8')
  if (mag === 'S1') {
    return safeStorage.decryptString(blob.subarray(2))
  }
  if (mag === 'A1') {
    return aesGcmOpen(blob.subarray(2), scryptKey(SETTINGS_SALT))
  }
  throw new Error('unknown secret blob')
}

/** One log line: base64(iv12 + tag16 + ciphertext) */
export function encryptLogLine(line: string): string {
  const key = scryptKey(LOGS_SALT)
  const iv = crypto.randomBytes(12)
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv)
  const enc = Buffer.concat([cipher.update(line, 'utf8'), cipher.final()])
  const tag = cipher.getAuthTag()
  return Buffer.concat([iv, tag, enc]).toString('base64')
}

export function decryptLogLine(encoded: string): string {
  const buf = Buffer.from(encoded.trim(), 'base64')
  if (buf.length < 29) throw new Error('short log line')
  const key = scryptKey(LOGS_SALT)
  const iv = buf.subarray(0, 12)
  const tag = buf.subarray(12, 28)
  const data = buf.subarray(28)
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv)
  decipher.setAuthTag(tag)
  return Buffer.concat([decipher.update(data), decipher.final()]).toString('utf8')
}

function aesGcmSeal(plain: string, key: Buffer, magic: string): Buffer {
  const iv = crypto.randomBytes(12)
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv)
  const enc = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()])
  const tag = cipher.getAuthTag()
  return Buffer.concat([Buffer.from(magic), iv, tag, enc])
}

function aesGcmOpen(rest: Buffer, key: Buffer): string {
  const iv = rest.subarray(0, 12)
  const tag = rest.subarray(12, 28)
  const data = rest.subarray(28)
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv)
  decipher.setAuthTag(tag)
  return Buffer.concat([decipher.update(data), decipher.final()]).toString('utf8')
}
