import { ensure, hash } from '../../omega-tirion/storage.ts'

export const source = 'scripts/omega-tirion/worker.ts'
export const anchor = 'tests/omega-tirion.test.ts'
export const sourceHash = 'ccda94ba054c4d397be0ed6b2c8056bc6bcbfe211c09c57371f131e959ff2c9e'
export const testsHash = '70284b798015dc668104ea107f0797b3a09ed79380f8ef0fd081066685ed4a11'
const expected = 'Tirion did not return a successful model result'
const classifications = [
  ['401', 'Tirion provider rejected authentication'],
  ['403', 'Tirion provider refused access (403)'],
  ['429', 'Tirion provider rate or quota limit']
]

// No free strings, paths or even issue-supplied literals cross the dispatch boundary.
const cases = classifications.flatMap(([code, actual]) => [`build 1${code}`, `build ${code}0`].map(input => ({
  code, input, actual, expected, regression: `tests/diagnose-${code}.test.ts`
})))
export function parseContract(body: unknown) {
  if (typeof body !== 'string' || Buffer.byteLength(body) > 256) return -1
  return cases.findIndex(({ input, expected }) => body.trim() === JSON.stringify({ function: 'diagnose', input, expected }))
}

export function contract(id: number) {
  ensure(Number.isInteger(id) && cases[id])
  return cases[id]
}

export function regressionText(id: number) {
  const { input, expected } = contract(id)
  return `import test from 'node:test'
import assert from 'node:assert/strict'
import { diagnose } from '../scripts/omega-tirion/worker.ts'

test('diagnostic boundary', () => {
  assert.equal(diagnose('${input}'), '${expected}')
})
`
}

export function excerpt(text: string) {
  const part = text.match(/^export function diagnose\(text: string\) \{\n[^}]+\}\n/m)?.[0]
  ensure(part && part.length < 2048)
  return part
}

export function boundary(code: string) { return `(?<!\\d)${code}(?!\\d)` }

// Admit the reviewed module and previous single-code boundary repairs, nothing else.
export function validateBase(text: string, tests: string, id: number) {
  let normalized = text
  for (const [code] of classifications) normalized = normalized.replace(`/${boundary(code)}|`, `/${code}|`)
  ensure(hash(normalized) === sourceHash && hash(tests) === testsHash)
  ensure(excerpt(text).includes(`/${contract(id).code}|`))
}

export function validateEdit(original: string, edited: string, id: number) {
  const { code } = contract(id)
  const before = excerpt(original)
  ensure(edited !== before && edited === before.replace(`/${code}|`, `/${boundary(code)}|`))
  return original.replace(before, () => edited)
}

export function checks(id: number) {
  const { code, actual } = contract(id)
  return [
    ...[code, `HTTP ${code}`, `[${code}]`, `status=${code}:`].map(input => [input, actual]),
    ...[`0${code}`, `${code}9`, `9${code}2`, 'unknown'].map(input => [input, expected]),
    ['connection_lost', 'Tirion lost provider connection'], ['unauthorized', classifications[0][1]],
    ...classifications
  ]
}
