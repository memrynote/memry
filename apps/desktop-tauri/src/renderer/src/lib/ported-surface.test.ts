import ts from 'typescript-6'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { installPortedApi, type PortedApiHost } from './ported-api'

// A release build that boots without the not-ported shim (WA-FLAG) reads `undefined` for every
// `window.api` name no step ported, and throws a TypeError where the shim rejected a promise.
// This reads the renderer's sources for `window.api` reads and for calls through the
// `createWindowApiForwarder` services, resolves each with no shim below, and fails on one that
// resolves to nothing unless KNOWN_UNPORTED lists it. Step 43 (#3560) deletes it with the shim.

// Vite takes only literal patterns, so the two globs repeat them.
const sources = import.meta.glob<string>(
  ['../**/*.{ts,tsx}', '!../**/*.{test,spec}.{ts,tsx}', '!../**/__tests__/**'],
  { query: '?raw', import: 'default', eager: true }
)
const modules = import.meta.glob<Record<string, unknown>>([
  '../**/*.{ts,tsx}',
  '!../**/*.{test,spec}.{ts,tsx}',
  '!../**/__tests__/**'
])

/**
 * The unported reads on origin/feat/tauri-v2 when this guard landed, by file (under
 * `renderer/src`) and read, each tagged with the open PR or lane that ports it. Delete a row in
 * the change that ports its read; the test fails on a row whose read is gone.
 */
const KNOWN_UNPORTED: Record<string, Record<string, string>> = {
  'agent-chat/agent-context.tsx': { 'window.api.agent': '#6360' },
  'agent-chat/composer.tsx': {
    'window.api.agent.getPreferences': '#6269',
    'window.api.agent.listBackendModels': 'no PR (#3545)'
  },
  'agent-chat/ref-picker.tsx': { 'window.api.calendar.listEvents': '#6307' },
  'agent-mcp/canvas-write-handler.ts': {
    'window.api.onMainInvoke': 'lane MCP-RB',
    'window.api.respondToMainInvoke': 'lane MCP-RB'
  },
  'agent-mcp/current-note-handler.ts': {
    'window.api.onMainInvoke': 'lane MCP-RB',
    'window.api.respondToMainInvoke': 'lane MCP-RB'
  },
  'agent-mcp/desktop-api-handler.ts': {
    // The agent's desktop-API tool resolves its operation names on `window.api` (#6307 ports one).
    'window.api': 'no PR (#3545)',
    'window.api.calendar.listProviders': 'no PR (#3545)',
    'window.api.onMainInvoke': 'lane MCP-RB',
    'window.api.respondToMainInvoke': 'lane MCP-RB'
  },
  'agent-mcp/insert-at-cursor-handler.ts': {
    'window.api.onMainInvoke': 'lane MCP-RB',
    'window.api.respondToMainInvoke': 'lane MCP-RB'
  },
  'components/folder-view/move-to-folder-dialog.tsx': {
    'folderViewService.getFolderSuggestions': '#6263'
  },
  'components/note/delete-note-tasks.tsx': { 'notesService.getCarriedTasks': '#6263' },
  'components/settings/calendar-default-target-row.tsx': {
    'calendarService.listProviderCalendars': '#6270',
    'calendarService.setDefaultProviderCalendar': '#6270'
  },
  'components/settings/calendar-provider-sections.tsx': {
    'calendarService.listProviders': '#6270'
  },
  'components/settings/generic-calendar-provider-panel.tsx': {
    'calendarService.getProviderStatus': '#6270'
  },
  'components/settings/ics-calendar-subscriptions.tsx': {
    'calendarService.updateIcsCalendar': 'lane calendar forwarder leftovers'
  },
  'components/settings/macos-calendar-provider-panel.tsx': {
    'calendarService.openOsCalendarSettings': 'lane calendar forwarder leftovers'
  },
  'hooks/use-bookmarks.ts': { 'window.api.onBookmarkUpdated': '#6345' },
  'hooks/use-folder-suggestions.ts': { 'folderViewService.getFolderSuggestions': '#6263' },
  'hooks/use-writable-calendars.ts': {
    'window.api.calendar.listProviders': '#6270',
    'window.api.calendar.listProviderCalendars': '#6270'
  },
  'lib/shortcut-bindings.ts': { 'window.api.onVaultStatusChanged': 'no PR (#6399)' },
  'pages/settings/agent-providers-section.tsx': {
    'window.api.agent.getPreferences': '#6269',
    'window.api.agent.setPreferences': '#6269',
    'window.api.agent.getBackendStatuses': 'lane AGENT-CHAT-CMDS',
    'window.api.agent.clearMemory': 'no PR (#3545)'
  },
  'services/calendar-service.ts': {
    'calendarService.getProviderStatus': '#6270',
    'calendarService.listGoogleCalendars': 'lane calendar forwarder leftovers',
    'calendarService.setDefaultGoogleCalendar': 'lane calendar forwarder leftovers'
  }
}

type Read = { file: string; read: string; line: number; resolves: () => boolean }

/** The names read off `at` outward, and whether a computed key cut the chain short. */
type Chain = { at: ts.Node; names: string[]; computed: boolean }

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

/** `(node as T).a?.b` gives `a`, `b`. */
function chainFrom(node: ts.Node): Chain {
  const names: string[] = []
  let current = node
  for (;;) {
    let parent = current.parent
    while (isWrapper(parent)) {
      current = parent
      parent = parent.parent
    }
    if (!isMemberAccess(parent) || parent.expression !== current) {
      return { at: node, names, computed: false }
    }
    const name = memberName(parent)
    if (name === undefined) return { at: node, names, computed: true }
    names.push(name)
    current = parent
  }
}

/**
 * The reads through `const api = window.api` (or `cond ? window.api : undefined`) in the block
 * that declares it. A reference that reads no member (`if (!api)`) reads nothing.
 */
function aliasChains(access: ts.Node): Chain[] | undefined {
  let current = access
  while (
    isWrapper(current.parent) ||
    (ts.isConditionalExpression(current.parent) && current.parent.condition !== current)
  ) {
    current = current.parent
  }
  const declaration = current.parent
  if (
    !ts.isVariableDeclaration(declaration) ||
    declaration.initializer !== current ||
    !ts.isIdentifier(declaration.name) ||
    (declaration.parent.flags & ts.NodeFlags.Const) === 0
  ) {
    return undefined
  }
  const alias = declaration.name
  const chains: Chain[] = []
  const visit = (node: ts.Node): void => {
    if (
      ts.isIdentifier(node) &&
      node !== alias &&
      node.text === alias.text &&
      !(ts.isPropertyAccessExpression(node.parent) && node.parent.name === node) &&
      !(ts.isPropertyAssignment(node.parent) && node.parent.name === node)
    ) {
      const chain = chainFrom(node)
      if (chain.names.length > 0 || chain.computed) chains.push(chain)
    }
    ts.forEachChild(node, visit)
  }
  visit(declaration.parent.parent.parent)
  return chains
}

function isForwarderCall(node: ts.Node): node is ts.CallExpression {
  return (
    ts.isCallExpression(node) &&
    ts.isIdentifier(node.expression) &&
    node.expression.text === 'createWindowApiForwarder'
  )
}

/**
 * The `() => window.api.<domain>` a forwarder falls back on: it is read only for a name the
 * forwarder lacks, and the scan checks each call through the forwarder instead.
 */
function inForwarderSelector(node: ts.Node): boolean {
  for (let current = node; current.parent; current = current.parent) {
    if (isForwarderCall(current.parent)) return current.parent.arguments[0] === current
  }
  return false
}

/** What `names` reach from `root`, `undefined` when a step is missing or throws. */
function lookUp(root: () => unknown, names: string[]): unknown {
  try {
    let value = root()
    for (const name of names) {
      if (value === null || value === undefined) return undefined
      // oxlint-disable-next-line anti-slop/no-reflect-get -- resolves a scanned property path
      value = Reflect.get(Object(value), name)
    }
    return value
  } catch {
    return undefined
  }
}

const shimless: PortedApiHost = {}
installPortedApi(shimless)

/** Glob keys are relative to `lib/`; rows name files under `renderer/src`. */
function fileOf(key: string): string {
  return key.startsWith('./') ? `lib/${key.slice(2)}` : key.replace(/^\.\.\//, '')
}

function scan(): { reads: Read[]; forwarders: number; load: () => Promise<void> } {
  const parsed = Object.entries(sources).map(([key, text]) => ({
    key,
    file: fileOf(key),
    tree: ts.createSourceFile(key, text, ts.ScriptTarget.Latest, true)
  }))

  // Every `const x = createWindowApiForwarder(...)`, by name.
  const forwarders = new Map<string, string>()
  for (const { key, tree } of parsed) {
    const visit = (node: ts.Node): void => {
      if (
        ts.isVariableDeclaration(node) &&
        ts.isIdentifier(node.name) &&
        node.initializer &&
        isForwarderCall(node.initializer)
      ) {
        forwarders.set(node.name.text, key)
      }
      ts.forEachChild(node, visit)
    }
    visit(tree)
  }

  const loaded = new Map<string, Record<string, unknown>>()
  const reads: Read[] = []
  for (const { file, tree } of parsed) {
    const add = (head: string, chain: Chain, root: () => unknown): void => {
      reads.push({
        file,
        read: [head, ...chain.names].join('.') + (chain.computed ? '[computed]' : ''),
        line: tree.getLineAndCharacterOfPosition(chain.at.getStart()).line + 1,
        // A bare `window.api` passed on, or a computed key, cannot be followed: unported.
        resolves: () =>
          !chain.computed && chain.names.length > 0 && lookUp(root, chain.names) !== undefined
      })
    }
    const visit = (node: ts.Node): void => {
      if (isMemberAccess(node)) {
        const root = unwrap(node.expression)
        const windowApi =
          ts.isIdentifier(root) && root.text === 'window' && memberName(node) === 'api'
        if (windowApi && !inForwarderSelector(node)) {
          const chain = chainFrom(node)
          const aliased = chain.names.length === 0 && !chain.computed && aliasChains(node)
          for (const each of aliased || [chain]) add('window.api', each, () => shimless.api)
        } else if (ts.isIdentifier(root) && forwarders.has(root.text)) {
          const service = root.text
          const name = memberName(node)
          const chain = {
            at: node,
            names: name === undefined ? [] : [name],
            computed: name === undefined
          }
          add(service, chain, () => loaded.get(service)?.[service])
        }
      }
      ts.forEachChild(node, visit)
    }
    visit(tree)
  }
  return {
    reads,
    forwarders: forwarders.size,
    // The forwarder modules, imported before any `resolves()` runs.
    load: async () => {
      for (const [service, key] of forwarders) loaded.set(service, await modules[key]())
    }
  }
}

describe('ported surface without the not-ported shim', () => {
  const { reads, forwarders, load } = scan()
  const previous = window.api
  let unported: Read[] = []

  beforeAll(async () => {
    await load()
    // Forwarders read the global `window.api` at each call: make it the shimless one.
    window.api = shimless.api as typeof window.api
    unported = reads.filter((read) => !read.resolves())
  })

  afterAll(() => {
    window.api = previous
  })

  it('finds the window.api reads and the forwarder calls', () => {
    expect(reads.filter((read) => read.read.startsWith('window.api')).length).toBeGreaterThan(50)
    expect(forwarders).toBeGreaterThanOrEqual(7)
  })

  it('serves every read with no shim, or KNOWN_UNPORTED lists it', () => {
    const unlisted = unported
      .filter((read) => KNOWN_UNPORTED[read.file]?.[read.read] === undefined)
      .map((read) => `${read.file}:${read.line} ${read.read}`)
    expect(
      unlisted,
      'port these reads to a service over commands.*; a shimless build reads undefined'
    ).toEqual([])
  })

  it('lists only reads that are still unported', () => {
    const live = new Set(unported.map((read) => `${read.file} ${read.read}`))
    const stale = Object.entries(KNOWN_UNPORTED).flatMap(([file, entries]) =>
      Object.keys(entries)
        .map((read) => `${file} ${read}`)
        .filter((entry) => !live.has(entry))
    )
    expect(stale, 'these reads are ported or gone: delete their KNOWN_UNPORTED rows').toEqual([])
  })
})
