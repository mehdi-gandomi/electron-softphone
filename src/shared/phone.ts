/**
 * Phone-number helpers shared by main and renderer.
 * Environment-neutral: no DOM, Electron or Node APIs.
 */

const PERSIAN_DIGITS = '۰۱۲۳۴۵۶۷۸۹'
const ARABIC_DIGITS = '٠١٢٣٤٥٦٧٨٩'

function toAsciiDigits(value: string): string {
  return value.replace(/[۰-۹٠-٩]/g, (ch) => {
    const persian = PERSIAN_DIGITS.indexOf(ch)
    if (persian >= 0) return String(persian)
    const arabic = ARABIC_DIGITS.indexOf(ch)
    return arabic >= 0 ? String(arabic) : ch
  })
}

/**
 * Digits-only comparison key.
 * Iranian prefixes (+98, 98, 0098) collapse to the national `0…` form so
 * 09121234567 / 9121234567 / +989121234567 / 00989121234567 all match.
 */
export function normalizePhoneNumber(value: string | null | undefined): string {
  const digits = toAsciiDigits(String(value || '')).replace(/\D+/g, '')
  if (!digits) return ''
  if (digits.startsWith('0098')) return `0${digits.slice(4)}`
  if (digits.startsWith('98') && digits.length > 11) return `0${digits.slice(2)}`
  if (digits.startsWith('0')) return digits
  if (digits.startsWith('9')) return `0${digits}`
  return digits
}

/** Last-10-digits match, so landline area-code padding differences still hit. */
export function phoneNumbersMatch(
  a: string | null | undefined,
  b: string | null | undefined
): boolean {
  const left = normalizePhoneNumber(a)
  const right = normalizePhoneNumber(b)
  if (!left || !right) return false
  if (left === right) return true
  if (left.length < 10 || right.length < 10) return false
  return left.slice(-10) === right.slice(-10)
}
