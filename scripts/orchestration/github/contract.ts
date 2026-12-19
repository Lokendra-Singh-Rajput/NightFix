import { ensure, hash } from '../../omega-tirion/storage.ts'

import { diagnostic, excerpt, fallback as expected, reviewedBase, testsHash, type Example } from './diagnostic.ts'
export { anchor, excerpt, source, sourceHash, testsHash } from './diagnostic.ts'
export type CaseId = number | Example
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

export function contract(id: number): typeof cases[number]
export function contract(id: CaseId): ReturnType<typeof diagnostic.resolve>
export function contract(id: CaseId) {
  if (typeof id !== 'number') return diagnostic.resolve(id)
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

export function validateTest(id: CaseId, test: string) {
  if (typeof id === 'number') ensure(test === regressionText(id))
  else diagnostic.validateTest(id, test)
}

export function boundary(code: string) { return `(?<!\\d)${code}(?!\\d)` }

export function validateBase(text: string, tests: string, id: CaseId) {
  if (typeof id !== 'number') return diagnostic.validateBase(text, tests, id)
  reviewedBase(text)
  ensure(hash(tests) === testsHash && excerpt(text).includes(`/${cases[id].code}|`))
}

export function validateEdit(original: string, edited: string, id: CaseId) {
  if (typeof id !== 'number') return diagnostic.validateEdit(original, edited, id)
  const { code } = cases[id]
  const before = excerpt(original)
  ensure(edited !== before && edited === before.replace(`/${code}|`, `/${boundary(code)}|`))
  return original.replace(before, () => edited)
}

export function checks(id: CaseId) {
  if (typeof id !== 'number') return diagnostic.controls(id)
  const { code, actual } = cases[id]
  return [
    ...[code, `HTTP ${code}`, `[${code}]`, `status=${code}:`].map(input => [input, actual]),
    ...[`0${code}`, `${code}9`, `9${code}2`, 'unknown'].map(input => [input, expected]),
    ['connection_lost', 'Tirion lost provider connection'], ['unauthorized', classifications[0][1]],
    ...classifications
  ]
}
