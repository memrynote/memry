export type ConstellationKind = 'hub' | 'note' | 'task' | 'day' | 'tag'

export type ConstellationNode = {
  readonly id: string
  readonly kind: ConstellationKind
  readonly label: string
  readonly x: number
  readonly y: number
  readonly r: number
  readonly threshold: number
  readonly labelPosition: 'above' | 'below'
  readonly floatDelay: string
  readonly floatDuration: string
}

export const CONSTELLATION_VIEW_W = 1120
export const CONSTELLATION_VIEW_H = 260

export const CONSTELLATION_KIND_STYLES: Record<
  ConstellationKind,
  { readonly fill: string; readonly halo: string }
> = {
  hub: { fill: '#FF671A', halo: 'rgb(255 103 26 / 0.38)' },
  note: { fill: '#4DB6A5', halo: 'rgb(77 182 165 / 0.34)' },
  task: { fill: '#F2A65A', halo: 'rgb(242 166 90 / 0.34)' },
  day: { fill: '#8B7CF6', halo: 'rgb(139 124 246 / 0.34)' },
  tag: { fill: '#5E9B63', halo: 'rgb(94 155 99 / 0.34)' }
}

export const CONSTELLATION_NODES: readonly ConstellationNode[] = [
  {
    id: 'vault',
    kind: 'hub',
    label: 'memrynote vault',
    x: 560,
    y: 128,
    r: 7,
    threshold: 0.06,
    labelPosition: 'below',
    floatDelay: '0s',
    floatDuration: '4.4s'
  },
  {
    id: 'lisbon',
    kind: 'note',
    label: '[[lisbon]]',
    x: 406,
    y: 86,
    r: 5.5,
    threshold: 0.16,
    labelPosition: 'above',
    floatDelay: '-0.8s',
    floatDuration: '4.8s'
  },
  {
    id: 'reading',
    kind: 'note',
    label: '[[reading-list]]',
    x: 716,
    y: 82,
    r: 5.5,
    threshold: 0.2,
    labelPosition: 'above',
    floatDelay: '-1.5s',
    floatDuration: '5.1s'
  },
  {
    id: 'local',
    kind: 'tag',
    label: '#local-first',
    x: 560,
    y: 44,
    r: 5,
    threshold: 0.24,
    labelPosition: 'above',
    floatDelay: '-2.1s',
    floatDuration: '4.6s'
  },
  {
    id: 'ship',
    kind: 'task',
    label: 'ship v2',
    x: 456,
    y: 190,
    r: 5,
    threshold: 0.3,
    labelPosition: 'below',
    floatDelay: '-0.4s',
    floatDuration: '5.3s'
  },
  {
    id: 'dec25',
    kind: 'day',
    label: 'Dec 25',
    x: 666,
    y: 192,
    r: 5,
    threshold: 0.34,
    labelPosition: 'below',
    floatDelay: '-1.9s',
    floatDuration: '4.9s'
  },
  {
    id: 'field',
    kind: 'note',
    label: '[[field-notes]]',
    x: 246,
    y: 152,
    r: 5,
    threshold: 0.48,
    labelPosition: 'above',
    floatDelay: '-2.7s',
    floatDuration: '5.4s'
  },
  {
    id: 'ideas',
    kind: 'note',
    label: '[[ideas]]',
    x: 874,
    y: 158,
    r: 5,
    threshold: 0.54,
    labelPosition: 'above',
    floatDelay: '-1.1s',
    floatDuration: '4.7s'
  },
  {
    id: 'otd',
    kind: 'day',
    label: 'On this day',
    x: 328,
    y: 214,
    r: 4.5,
    threshold: 0.68,
    labelPosition: 'below',
    floatDelay: '-3.1s',
    floatDuration: '5.2s'
  },
  {
    id: 'encrypted',
    kind: 'tag',
    label: '#encrypted',
    x: 794,
    y: 212,
    r: 4.5,
    threshold: 0.72,
    labelPosition: 'below',
    floatDelay: '-0.6s',
    floatDuration: '5.0s'
  },
  {
    id: 'ferry',
    kind: 'task',
    label: 'book ferry',
    x: 148,
    y: 84,
    r: 4.5,
    threshold: 0.78,
    labelPosition: 'above',
    floatDelay: '-2.4s',
    floatDuration: '5.6s'
  },
  {
    id: 'review',
    kind: 'task',
    label: 'weekly review',
    x: 976,
    y: 86,
    r: 4.5,
    threshold: 0.84,
    labelPosition: 'above',
    floatDelay: '-1.7s',
    floatDuration: '4.5s'
  },
  {
    id: 'markdown',
    kind: 'tag',
    label: '#markdown',
    x: 108,
    y: 194,
    r: 4.5,
    threshold: 0.92,
    labelPosition: 'below',
    floatDelay: '-3.4s',
    floatDuration: '5.1s'
  }
]

export const CONSTELLATION_EDGES: readonly (readonly [string, string])[] = [
  ['vault', 'lisbon'],
  ['vault', 'reading'],
  ['vault', 'local'],
  ['vault', 'ship'],
  ['vault', 'dec25'],
  ['lisbon', 'local'],
  ['reading', 'local'],
  ['lisbon', 'field'],
  ['lisbon', 'ship'],
  ['reading', 'ideas'],
  ['reading', 'dec25'],
  ['ship', 'dec25'],
  ['ship', 'otd'],
  ['field', 'otd'],
  ['field', 'ferry'],
  ['field', 'markdown'],
  ['ideas', 'encrypted'],
  ['ideas', 'review']
]

export const CONSTELLATION_NODE_BY_ID: ReadonlyMap<string, ConstellationNode> = new Map(
  CONSTELLATION_NODES.map((node) => [node.id, node])
)

export const CONSTELLATION_NEIGHBORS_BY_ID: ReadonlyMap<string, ReadonlySet<string>> = (() => {
  const map = new Map<string, Set<string>>()
  for (const node of CONSTELLATION_NODES) map.set(node.id, new Set([node.id]))
  for (const [a, b] of CONSTELLATION_EDGES) {
    map.get(a)?.add(b)
    map.get(b)?.add(a)
  }
  return map
})()

export const CONSTELLATION_INCIDENT_NODES_BY_ID: ReadonlyMap<string, readonly ConstellationNode[]> =
  (() => {
    const map = new Map<string, ConstellationNode[]>()
    for (const node of CONSTELLATION_NODES) map.set(node.id, [])
    for (const [a, b] of CONSTELLATION_EDGES) {
      const nodeA = CONSTELLATION_NODE_BY_ID.get(a)
      const nodeB = CONSTELLATION_NODE_BY_ID.get(b)
      if (nodeA && nodeB) {
        map.get(a)?.push(nodeB)
        map.get(b)?.push(nodeA)
      }
    }
    return map
  })()
