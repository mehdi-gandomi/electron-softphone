import assert from 'node:assert/strict'
import { resolveCallerNumber } from './callerId.ts'

const mobile = '09364779046'
const landline = '02188776655'
const extension = '203'

assert.equal(
  resolveCallerNumber({ from: `"${mobile}" <sip:anonymous@anonymous.invalid>` }),
  mobile
)
assert.equal(resolveCallerNumber({ from: `<sip:${extension}@192.168.1.10>` }), extension)
assert.equal(
  resolveCallerNumber({ from: `"${landline}" <sip:800@pbx>` }),
  landline
)
assert.equal(
  resolveCallerNumber({
    pai: `<sip:${mobile}@pbx>`,
    from: '<sip:800@pbx>',
  }),
  mobile
)
assert.equal(
  resolveCallerNumber({ from: '"021-8877-6655" <sip:unknown@pbx>' }),
  landline
)
assert.equal(
  resolveCallerNumber({ from: '"Anonymous" <sip:anonymous@anonymous.invalid>' }),
  ''
)
assert.equal(resolveCallerNumber({ diversion: '<sip:800@pbx>' }), '')
assert.equal(
  resolveCallerNumber({ from: '<sip:+989364779046@pbx>' }),
  '+989364779046'
)
assert.equal(
  resolveCallerNumber({ extra: [`<sip:${extension}@pbx>`] }),
  extension
)

console.log('caller id ok')
