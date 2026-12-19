import { isDeepStrictEqual as same } from 'node:util'
import ts from 'typescript'
import { ensure, hash } from '../../omega-tirion/storage.ts'

export type RepairCase = { input: string, expected: string, actual: string, regression: string }
export type Role = 'detective' | 'reproducer' | 'surgeon'

// Code, not issue metadata, owns every capability, path, oracle and validation rule.
export interface TargetAdapter<Id> {
  source: string
  anchor: string
  parse(input: unknown): Id
  resolve(id: Id): RepairCase
  excerpt(original: string): string
  validateBase(original: string, tests: string, id: Id): void
  validateCause(id: Id, proposal: unknown): void
  validateTest(id: Id, text: string): void
  validateEdit(original: string, edited: string, id: Id): string
  controls(id: Id): string[][]
  task(id: Id, role: Role): string
}

export const source = 'scripts/omega-tirion/worker.ts'
export const anchor = 'tests/omega-tirion.test.ts'
export const sourceHash = 'ccda94ba054c4d397be0ed6b2c8056bc6bcbfe211c09c57371f131e959ff2c9e'
export const testsHash = '70284b798015dc668104ea107f0797b3a09ed79380f8ef0fd081066685ed4a11'
export const fallback = 'Tirion did not return a successful model result'
const rate = 'Tirion provider rate or quota limit'
const outputs = {
  '401': 'Tirion provider rejected authentication', '403': 'Tirion provider refused access (403)',
  '429': rate, 'rate-limit': rate, 'quota-exceeded': rate
}
const atoms = { '401': '401', '403': '403', '429': '429', 'rate-limit': 'rate.limit', 'quota-exceeded': 'quota exceeded' }
type Rule = keyof typeof atoms
export type Example = { version: 2, target: 'diagnose', rule: Rule, input: string }
const context = new Set(['build', 'release', 'version', 'job', 'run', 'id', 'order', 'number', 'code', 'ref',
  'test', 'case', 'ticket', 'batch', 'item', 'record', 'report', 'request', 'log', 'status', 'http', 'error',
  'event', 'result', 'message', 'note', 'value', 'sample', 'retry', 'ok', 'now', 'again', 'today', 'is', 'the', 'was'])

// Exactly one candidate embedded in a larger token. Only fixed vocabulary may surround it.
// Keep the spelling/case of the witness, not free-form text or an issue-provided verdict.
function parse(input: unknown): Example {
  ensure(typeof input === 'string' && input.length <= 64 && /^[a-zA-Z0-9]+(?:[ ._:-][a-zA-Z0-9]+)*$/.test(input), 'Unsupported example')
  const value = input.toLowerCase()
  const matches = [...value.matchAll(/(?=(401|403|429|rate[ ._-]limit|quota exceeded))/g)]
  ensure(matches.length === 1, matches.length ? 'Ambiguous example' : 'Unsupported example')
  const [{ index, 1: match }] = matches
  const rule = (match.startsWith('rate') ? 'rate-limit' : match.startsWith('quota') ? 'quota-exceeded' : match) as Rule
  const numeric = rule === atoms[rule]
  const left = value.slice(0, index), right = value.slice(index + match.length)
  const affix = numeric ? /\d/ : /[a-z0-9]/
  let start = left.length
  while (start > 0 && affix.test(left[start - 1])) start--
  const before = left.slice(start)
  const after = right.match(numeric ? /^\d+/ : /^[a-z0-9]+/)?.[0] ?? ''
  ensure(before || after, 'Already correct')
  if (rule === 'rate-limit' && !before) ensure(!['s', 'ed', 'ing'].includes(after), 'Already correct')
  ensure(before.length + after.length <= 10, 'Unsupported affix')
  ensure(!/secret|password|token|credential|auth|forbidden|timeout|eperm|eacces|enoent/.test(value), 'Untrusted or ambiguous example')
  const words = [left.slice(0, left.length - before.length), right.slice(after.length)]
    .flatMap(part => part.split(/[ ._:-]/)).filter(Boolean)
  ensure(words.length <= 4 && words.every(word => context.has(word)), 'Untrusted context')
  return { version: 2, target: 'diagnose', rule, input }
}

function resolve(id: Example) {
  ensure(same(id, parse(id.input)))
  return { input: id.input, expected: fallback, actual: outputs[id.rule], regression: `tests/diagnose-${id.rule}.test.ts` }
}

export function excerpt(text: string) {
  const part = text.match(/^export function diagnose\(text: string\) \{\n[^}]+\}\n/m)?.[0]
  ensure(part && part.length < 2048)
  return part
}

function tree(text: string) {
  const file = ts.createSourceFile('candidate.ts', text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS)
  ensure(!(file as ts.SourceFile & { parseDiagnostics: unknown[] }).parseDiagnostics.length)
  return file
}

// A single, fixed-width negative lookaround at each edge. The only optional group is
// a finite set of literal provider inflections. Never compile an unvalidated regex.
function guarded(value: string, rule: Rule) {
  const atom = atoms[rule]
  const classes = rule === atom ? ['\\d', '[0-9]'] : ['[a-z0-9]', '[A-Za-z0-9]', '[0-9a-z]', '[a-zA-Z0-9]', '[a-z\\d]', '[\\da-z]']
  const [left, right, extra] = value.split(atom)
  if (extra !== undefined || !right) return false
  const guard = right.lastIndexOf('(?!')
  if (!classes.some(c => left === `(?<!${c})` && right.slice(guard) === `(?!${c})`)) return false
  if (rule !== 'rate-limit') return guard === 0
  const group = right.slice(0, guard)
  const suffixes = group.slice(3, -2).split('|')
  return group.startsWith('(?:') && group.endsWith(')?') && suffixes.length === 3 &&
    ['ed', 'ing', 's'].every(suffix => suffixes.includes(suffix))
}

// Reverse only reviewed guards for fingerprinting, never to generate a repair.
export function reviewedBase(original: string) {
  let normalized = original
  for (const rule of Object.keys(atoms) as Rule[]) {
    const atom = atoms[rule]
    const start = normalized.indexOf(atom)
    ensure(start >= 0)
    const from = Math.max(normalized.lastIndexOf('/', start), normalized.lastIndexOf('|', start)) + 1
    const suffix = start + atom.length
    const fromEnd = normalized.startsWith('(?:', suffix) ? normalized.indexOf(')?', suffix) + 2 : suffix
    const to = normalized.indexOf(rule === 'quota-exceeded' ? '/' : '|', fromEnd)
    if (guarded(normalized.slice(from, to), rule)) normalized = normalized.slice(0, from) + atom + normalized.slice(to)
  }
  ensure(hash(normalized) === sourceHash)
  return normalized
}

function validateEdit(original: string, edited: string, id: Example) {
  const part = excerpt(original), atom = atoms[id.rule]
  const start = part.indexOf(atom), end = start + atom.length
  ensure(edited.length < 2048 && start >= 0 && edited.startsWith(part.slice(0, start)) && edited.endsWith(part.slice(end)))
  const replacement = edited.slice(start, edited.length - (part.length - end))
  ensure(guarded(replacement, id.rule))
  const file = tree(edited)
  const fn = file.statements[0]
  ensure(file.statements.length === 1 && ts.isFunctionDeclaration(fn) && fn.body?.statements.some(statement => {
    if (!ts.isIfStatement(statement) || !ts.isCallExpression(statement.expression)) return false
    const access = statement.expression.expression
    return ts.isPropertyAccessExpression(access) && ts.isRegularExpressionLiteral(access.expression) && access.expression.text.includes(replacement)
  }))
  const fixed = original.replace(part, () => edited)
  reviewedBase(fixed)
  return fixed
}

function validateTest(id: Example, text: string) {
  const { input, expected } = resolve(id)
  ensure(text.length <= 512 && text.endsWith('\n') && !/[^\x20-\x7e\n\t]|\\|\/\/|\/\*/.test(text))
  const file = tree(text)
  const statements = file.statements
  ensure(statements.length === 4)
  // Only quote choice, formatting and semicolons are flexible. Check every leaf, including
  // punctuation and modifiers, as well as the enclosing call/arrow/block shape.
  const literal = (s: string) => JSON.stringify(s)
  const expectedTokens = ['import', 'test', 'from', literal('node:test'), 'import', 'assert', 'from', literal('node:assert/strict'),
    'import', '{', 'diagnose', '}', 'from', literal(`../${source}`), 'test', '(', literal('diagnostic boundary'), ',', '(', ')', '=>', '{',
    'assert', '.', 'equal', '(', 'diagnose', '(', literal(input), ')', ',', literal(expected), ')', '}', ')']
  const tokens: string[] = []
  function visit(n: ts.Node) {
    if (ts.isStringLiteral(n)) tokens.push(literal(n.text))
    else if (n.kind === ts.SyntaxKind.SemicolonToken || n.kind === ts.SyntaxKind.EndOfFileToken) return
    else if (ts.isToken(n)) tokens.push(n.getText(file))
    else n.getChildren(file).forEach(visit)
  }
  visit(file)
  ensure(same(tokens, expectedTokens) && statements.slice(0, 3).every(ts.isImportDeclaration))
  const last = statements[3]
  ensure(ts.isExpressionStatement(last) && ts.isCallExpression(last.expression))
  const callback = last.expression.arguments[1]
  ensure(ts.isArrowFunction(callback) && ts.isBlock(callback.body) && callback.body.statements.length === 1)
  const assertion = callback.body.statements[0]
  ensure(ts.isExpressionStatement(assertion) && ts.isCallExpression(assertion.expression))
  const [call, verdict] = assertion.expression.arguments
  ensure(ts.isCallExpression(call) && ts.isStringLiteral(call.arguments[0]) && ts.isStringLiteral(verdict))
}

function controls({ rule, input }: Example) {
  const actual = outputs[rule]
  const rows = [
    ['sign in required', 'Tirion provider sign-in required'], ['HTTP 401: Unauthorized', outputs['401']],
    ['invalid_api_key', outputs['401']], ['invalid_grant', outputs['401']], ['FORBIDDEN', outputs['403']],
    ['EACCES', 'OS denied Tirion access'], ['token expired', 'Tirion credential unavailable or expired'],
    ['fail_on_ask', 'Tirion required interactive approval'], ['ENOENT', 'Tirion executable or required file not found'],
    ['connection_lost', 'Tirion lost provider connection'], ['timeout', 'Tirion timed out'], ['unknown', fallback],
    ['quota exceeded', rate], ['Rate limit', rate], ['RATE_LIMIT_EXCEEDED', rate], ['rate-limit', rate], ['rate.limit', rate],
    ['provider rate limited', rate], ['RATE_LIMITED', rate], ['Rate limiting', rate], ['rate limits exceeded', rate]
  ]
  for (const code of ['401', '403', '429'] as const) {
    for (const value of [code, `HTTP ${code}`, `status=${code}:`, `[${code}]`, `x${code}y`]) rows.push([value, outputs[code]])
  }
  const numeric = rule === atoms[rule]
  const witnesses = numeric ? [rule] : rule === 'rate-limit' ? ['RATE limit', 'rate_LIMIT', 'RaTe-limit', 'rate.limit'] : ['QuOtA EXCEEDED']
  for (const value of witnesses) {
    rows.push([`provider_${value}_error`, actual], [`[${value}]`, actual])
    for (const [left, right] of numeric ? [['78', ''], ['', '57'], ['0', '09']] : [['pre', ''], ['', 'less'], ['2', '7']]) {
      rows.push([`note ${left}${value}${right} now`, fallback])
    }
  }
  return rows.filter(([value]) => value !== input)
}

function task(id: Example, role: Role) {
  const { input, expected, actual } = resolve(id)
  const facts = `Read diagnose.ts. Observed diagnose(${JSON.stringify(input)}) = ${JSON.stringify(actual)}; required ${JSON.stringify(expected)}.`
  const policy = 'Codes must not be inside longer decimal numbers. Provider phrases must not touch ASCII letters or digits; underscores are delimiters. Keep real errors including rate limits, rate limited and rate limiting, and all other behavior.'
  const inflections = id.rule === 'rate-limit' ? ' Account for all three valid inflections with one optional noncapturing group of literal suffix alternatives before the final guard.' : ''
  const jobs = {
    detective: 'Identify the responsible alternative and cause. Create only cause.json as a JSON object with two fields: rule (401, 403, 429, rate-limit or quota-exceeded as a string), cause (embedded-number or embedded-phrase as a string). No prose.',
    reproducer: `Create only regression.test.ts. Import default test from node:test, default assert from node:assert/strict, then named diagnose from ../${source}. Write one test named diagnostic boundary with a zero-argument synchronous arrow block and one assert.equal of the literal diagnose call against the required literal. Single or double quotes, no comments or extra code, final newline.`,
    surgeon: `Confirmed fault: ${id.rule}. Read the regression but preserve every byte. Edit only diagnose.ts. Guard just the responsible regex alternative on both sides with fixed-width negative lookarounds, using the same decimal or ASCII alphanumeric class on both sides.${inflections} Preserve its internal pattern, flags and every other byte. No special cases.`
  }
  return `${role}: Do not run commands. ${facts} ${policy} ${jobs[role]}`
}

export const diagnostic: TargetAdapter<Example> = {
  source, anchor, parse, resolve, excerpt, task, validateTest, validateEdit,
  validateBase(original, tests, id) {
    const base = reviewedBase(original)
    ensure(hash(tests) === testsHash)
    const atom = atoms[id.rule]
    const index = base.indexOf(atom)
    ensure(original.includes(base.slice(index - 1, index + atom.length + 1)), 'Already correct')
  },
  validateCause(id, proposal) {
    ensure(same(proposal, { rule: id.rule, cause: atoms[id.rule] === id.rule ? 'embedded-number' : 'embedded-phrase' }))
  },
  controls
}
