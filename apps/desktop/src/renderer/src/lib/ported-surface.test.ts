import ts from 'typescript-6'
import { describe, expect, it } from 'vitest'

const sources = import.meta.glob<string>(
  ['../**/*.{ts,tsx}', '!../**/*.{test,spec}.{ts,tsx}', '!../**/__tests__/**'],
  { query: '?raw', import: 'default', eager: true }
)

/** `(x)`, `x as T`, `x!`, `x satisfies T`, `<T>x`: the same value as `x`. */
function isWrapper(
  node: ts.Node
): node is
  | ts.ParenthesizedExpression
  | ts.AsExpression
  | ts.NonNullExpression
  | ts.SatisfiesExpression
  | ts.TypeAssertion {
  return (
    ts.isParenthesizedExpression(node) ||
    ts.isAsExpression(node) ||
    ts.isNonNullExpression(node) ||
    ts.isSatisfiesExpression(node) ||
    ts.isTypeAssertionExpression(node)
  )
}

function unwrap(node: ts.Expression): ts.Expression {
  let current = node
  while (isWrapper(current)) current = current.expression
  return current
}

/** `x.name` or `x['name']`; `undefined` for a computed key, which no scan can follow. */
function memberName(node: ts.PropertyAccessExpression | ts.ElementAccessExpression) {
  if (ts.isPropertyAccessExpression(node)) return node.name.text
  if (ts.isStringLiteralLike(node.argumentExpression)) return node.argumentExpression.text
  return undefined
}

function isMemberAccess(
  node: ts.Node
): node is ts.PropertyAccessExpression | ts.ElementAccessExpression {
  return ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)
}

function retiredAccesses(file: string, source: string): string[] {
  const tree = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true)
  const reads: string[] = []
  function visit(node: ts.Node): void {
    if (isMemberAccess(node)) {
      const root = unwrap(node.expression)
      const name = memberName(node)
      if (
        ts.isIdentifier(root) &&
        root.text === 'window' &&
        (name === 'api' || name === 'electron')
      ) {
        reads.push(
          `${file}:${tree.getLineAndCharacterOfPosition(node.getStart()).line + 1} ${name}`
        )
      }
    }
    if (
      ts.isCallExpression(node) &&
      ts.isIdentifier(node.expression) &&
      node.expression.text === 'createWindowApiForwarder'
    ) {
      reads.push(
        `${file}:${tree.getLineAndCharacterOfPosition(node.getStart()).line + 1} forwarder`
      )
    }
    ts.forEachChild(node, visit)
  }
  visit(tree)
  return reads
}

describe('renderer without a preload bridge', () => {
  it('detects direct, aliased and computed reads and forwarder creation', () => {
    const fixture = [
      "const api = (window as Window)['api']",
      "window?.['electron'].ipcRenderer.invoke('x')",
      'createWindowApiForwarder(() => api.notes)'
    ].join('\n')
    expect(retiredAccesses('fixture.ts', fixture)).toEqual([
      'fixture.ts:1 api',
      'fixture.ts:2 electron',
      'fixture.ts:3 forwarder'
    ])
  })

  it('scans the renderer entry points and services', () => {
    expect(Object.keys(sources)).toEqual(
      expect.arrayContaining(['../App.tsx', '../services/notes-service.ts'])
    )
  })

  it('requires every renderer caller to use a service or binding, without exceptions', () => {
    expect(
      Object.entries(sources).flatMap(([file, source]) => retiredAccesses(file, source))
    ).toEqual([])
  })
})
