import ts from 'typescript'
import { hash, source } from '../omega-tirion/fixture.ts'

type Boundary = { start: number, end: number, expected: number, actual: number }
type Lines = { first: number, last: number }
type Observations = {
  file: typeof source
  sourceHash: string
  functionName: string
  declarationLines: Lines
  returnLines: Lines
  expression: string
  contract: 'inclusive integer endpoints, start <= end'
  checks: Boundary[]
}

export type Investigation =
  | { status: 'not-diagnosed', reason: 'unknown-function' | 'ambiguous-function' | 'unsupported-source' }
  | { status: 'not-diagnosed', reason: 'contract-satisfied' | 'unrecognized-mismatch', observations: Observations }
  | { status: 'likely-cause', observations: Observations, inference: string, proposedRegression: Boundary }

// Interpret only bounded linear integer arithmetic. No calls, properties, global lookup or JS execution.
function evaluate(node: ts.Expression, bindings: Map<string, number>): number | undefined {
  if (ts.isIdentifier(node)) return bindings.get(node.text)
  if (ts.isNumericLiteral(node) && /^\d{1,2}$/.test(node.text)) return Number(node.text)
  if (ts.isParenthesizedExpression(node)) return evaluate(node.expression, bindings)
  if (!ts.isBinaryExpression(node)) return
  const left = evaluate(node.left, bindings)
  const right = evaluate(node.right, bindings)
  if (left === undefined || right === undefined) return
  if (node.operatorToken.kind === ts.SyntaxKind.MinusToken) return left - right
  if (node.operatorToken.kind === ts.SyntaxKind.PlusToken) return left + right
}

function parameter(p: ts.ParameterDeclaration) {
  if (ts.isIdentifier(p.name) && p.type?.kind === ts.SyntaxKind.NumberKeyword &&
      !p.initializer && !p.dotDotDotToken && !p.questionToken && !p.modifiers) return p.name.text
}

export function identifiers(title: string) {
  return new Set(title.match(/[$_\p{ID_Continue}\u200c\u200d]+/gu))
}

// Only the trusted days.ts fixture has this contract. The source argument permits isolated test variants.
export function investigate(title: string, text: string): Investigation {
  const unsupported = { status: 'not-diagnosed', reason: 'unsupported-source' } as const
  if (text.length > 2048) return unsupported
  const file = ts.createSourceFile(source, text, ts.ScriptTarget.ESNext)
  const tokens = identifiers(title)
  const matches = file.statements.filter(ts.isFunctionDeclaration).filter(fn => fn.name && tokens.has(fn.name.text))
  if (!matches.length) return { status: 'not-diagnosed', reason: 'unknown-function' }
  if (matches.length !== 1) return { status: 'not-diagnosed', reason: 'ambiguous-function' }
  const fn = matches[0]
  if (file.statements.length !== 1 || !fn.name || fn.modifiers?.length !== 1 ||
      fn.modifiers[0].kind !== ts.SyntaxKind.ExportKeyword || fn.asteriskToken || fn.typeParameters ||
      fn.parameters.length !== 2 || (fn.type && fn.type.kind !== ts.SyntaxKind.NumberKeyword) ||
      fn.body?.statements.length !== 1) return unsupported
  const [first, last] = fn.parameters.map(parameter)
  const statement = fn.body.statements[0]
  if (!first || !last || first === last || !ts.isReturnStatement(statement) || !statement.expression) return unsupported
  const expr = statement.expression
  if (expr.getWidth(file) > 128) return unsupported
  // A recovered AST for malformed syntax must not be mistaken for a valid implementation.
  const options = { noLib: true, noResolve: true, types: [] }
  const program = ts.createProgram([source], options, {
    ...ts.createCompilerHost(options), getSourceFile: name => name === source ? file : undefined
  })
  if (program.getSyntacticDiagnostics(file).length) return unsupported

  const checks: Boundary[] = []
  for (const [start, end] of [[4, 4], [8, 9], [2, 6]]) {
    const actual = evaluate(expr, new Map([[first, start], [last, end]]))
    if (actual === undefined) return unsupported
    // Independent oracle: enumerate both endpoints rather than reusing the suspected formula.
    let expected = 0
    for (let i = start; i <= end; i++) expected++
    checks.push({ start, end, expected, actual })
  }
  const line = (pos: number) => file.getLineAndCharacterOfPosition(pos).line + 1
  const lines = (node: ts.Node) => ({ first: line(node.getStart(file)), last: line(node.end - 1) })
  const observations: Observations = {
    file: source, sourceHash: hash(text), functionName: fn.name.text,
    declarationLines: lines(fn), returnLines: lines(statement),
    expression: ts.createPrinter({ removeComments: true }).printNode(ts.EmitHint.Expression, expr, file),
    contract: 'inclusive integer endpoints, start <= end', checks
  }
  if (!checks.every(c => c.expected - c.actual === 1)) {
    const reason = checks.every(c => c.expected === c.actual) ? 'contract-satisfied' : 'unrecognized-mismatch'
    return { status: 'not-diagnosed', reason, observations }
  }
  return {
    status: 'likely-cause', observations,
    inference: 'The function appears to count gaps rather than inclusive endpoints: every checked range is short by one.',
    proposedRegression: checks[0]
  }
}
