import { useEffect, useRef, useState } from 'react'
import { GRAPH_EDGES, GRAPH_NODES } from '../data/landing-v2-data'
import type { DemoSceneId, GraphNode, GraphNodeKind } from '../types'
import { V2NotesCanvasTile } from './V2NotesCanvasTile'
import { BentoTile, ChapterHeading, DemoJumpButton, RailChapter } from './V2Primitives'

type WikilinkOption = {
  readonly id: string
  readonly title: string
  readonly folder: string | null
  readonly kind: 'note' | 'create'
}

const WIKILINK_STEPS: readonly string[] = [
  '[[Lis',
  '[[Lis',
  '[[Lis',
  '[[Lis',
  '[[Lis',
  '[[Lis',
  '[[Lis',
  '[[Lis',
  '',
  '',
  '[',
  '[[',
  '[[L',
  '[[Li',
  '[[Lis',
  '[[Lis',
  '[[Lis',
  '[[Lis'
]
const WIKILINK_OPTIONS: readonly WikilinkOption[] = [
  { id: 'lisbon-notes', title: 'Lisbon Notes', folder: 'travel', kind: 'note' },
  { id: 'local-guide', title: 'A local’s guide to Lisbon', folder: 'reading', kind: 'note' },
  { id: 'create-lis', title: 'Lis', folder: null, kind: 'create' }
]
const GRAPH_KIND_STYLES: Record<
  GraphNodeKind,
  { readonly fill: string; readonly halo: string; readonly legend: string }
> = {
  note: { fill: '#4DB6A5', halo: 'rgba(77, 182, 165, 0.35)', legend: 'Notes' },
  task: { fill: '#F2A65A', halo: 'rgba(242, 166, 90, 0.35)', legend: 'Tasks' },
  day: { fill: '#8B7CF6', halo: 'rgba(139, 124, 246, 0.35)', legend: 'Days' },
  tag: { fill: '#5E9B63', halo: 'rgba(94, 155, 99, 0.35)', legend: 'Tags' }
}
const GRAPH_LEGEND_KINDS: readonly GraphNodeKind[] = ['note', 'task', 'day', 'tag']
const GRAPH_NODE_TITLES: Record<string, string> = {
  lisbon: 'Lisbon Notes',
  alfama: 'Alfama',
  sardines: 'Book sardines',
  aug7: 'Aug 7',
  ferry: 'Ferry to Cacilhas',
  travel: '#travel',
  pack: 'Pack bags',
  cacilhas: 'Cacilhas',
  aug8: 'Aug 8',
  tram: 'Tram 28',
  taxi: 'Book taxi',
  guide: 'Lisbon guide'
}
const GRAPH_NODE_BY_ID: ReadonlyMap<string, GraphNode> = new Map(GRAPH_NODES.map((n) => [n.id, n]))
const GRAPH_NEIGHBORS: ReadonlyMap<string, ReadonlySet<string>> = (() => {
  const map = new Map<string, Set<string>>()
  for (const node of GRAPH_NODES) map.set(node.id, new Set([node.id]))
  for (const [a, b] of GRAPH_EDGES) {
    map.get(a)?.add(b)
    map.get(b)?.add(a)
  }
  return map
})()

const PROPERTY_ROWS: readonly {
  readonly label: string
  readonly value: string
  readonly pillClass: string | null
  readonly dot?: boolean
  readonly iconD: string
  readonly circle?: boolean
  readonly rect?: boolean
}[] = [
  {
    label: 'Project',
    value: 'Lisbon Weekend',
    pillClass:
      'bg-[color-mix(in_oklab,var(--v2-word-blue)_16%,transparent)] text-[var(--v2-word-blue)]',
    dot: true,
    iconD: 'M3 6h6l2 2h10v11H3z'
  },
  {
    label: 'Status',
    value: 'In progress',
    pillClass:
      'bg-[color-mix(in_oklab,var(--v2-word-orange)_16%,transparent)] text-[var(--v2-word-orange)]',
    iconD: 'M12 8v4l3 2',
    circle: true
  },
  {
    label: 'Relation',
    value: 'Ferry to Cacilhas',
    pillClass:
      'bg-[color-mix(in_oklab,var(--v2-word-red)_16%,transparent)] text-[var(--v2-word-red)]',
    iconD: 'M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1'
  },
  { label: 'Date', value: 'Fri, Aug 7', pillClass: null, iconD: 'M3 10h18', rect: true }
]

function getGraphLabelPlacement(node: GraphNode): {
  readonly x: number
  readonly y: number
  readonly anchor: 'start' | 'end'
} {
  return node.id === 'sardines' || node.x >= 275
    ? { x: node.x - node.r - 6, y: node.y + 4, anchor: 'end' }
    : { x: node.x + node.r + 6, y: node.y + 4, anchor: 'start' }
}

function WikilinkEditorTile() {
  const [stepIndex, setStepIndex] = useState(0)
  const [highlightedIndex, setHighlightedIndex] = useState(0)
  const [insertedLink, setInsertedLink] = useState<string | null>(null)
  const pausedRef = useRef(false)

  useEffect(() => {
    if (
      typeof window === 'undefined' ||
      window.matchMedia('(prefers-reduced-motion: reduce)').matches
    ) {
      return undefined
    }
    const id = window.setInterval(() => {
      if (!pausedRef.current) setStepIndex((prev) => (prev + 1) % WIKILINK_STEPS.length)
    }, 320)
    return () => window.clearInterval(id)
  }, [])

  const typedText = WIKILINK_STEPS[stepIndex] ?? WIKILINK_STEPS[0]
  const typedQuery = typedText.startsWith('[[') ? typedText.slice(2) : ''
  const showMenu = insertedLink === null && typedText.startsWith('[[')

  return (
    <BentoTile
      title="Link as you type."
      description="Type [[ and pick a note. Backlinks write themselves, both ways."
      titleMaxWidthClass="lg:max-w-[470px]"
    >
      <div
        onMouseEnter={() => {
          pausedRef.current = true
        }}
        onMouseLeave={() => {
          if (insertedLink === null) pausedRef.current = false
        }}
        onFocus={() => {
          pausedRef.current = true
        }}
        onBlur={() => {
          if (insertedLink === null) pausedRef.current = false
        }}
        className="v2-obj v2-font-ui relative flex min-h-[380px] flex-col gap-3 px-5 pb-6 pt-5 sm:px-[34px] sm:pb-[26px] lg:h-[356px] lg:min-h-0"
      >
        <p className="text-[12px] leading-[16px] text-[var(--v2-ink-faint)]">
          travel / Lisbon weekend
        </p>
        <h3 className="v2-font-heading pt-1 text-[28px] font-medium leading-[34px] tracking-[-0.02em] text-[var(--v2-ink)] sm:text-[32px] sm:leading-[40px]">
          Lisbon weekend
        </h3>
        <div className="flex gap-[6px]">
          <span className="flex h-[22px] items-center rounded-full bg-[color-mix(in_oklab,var(--v2-word-red)_16%,transparent)] px-[9px] text-[11px] leading-[14px] text-[var(--v2-word-red)]">
            travel
          </span>
          <span className="flex h-[22px] items-center rounded-full bg-[color-mix(in_oklab,var(--v2-word-blue)_16%,transparent)] px-[9px] text-[11px] leading-[14px] text-[var(--v2-word-blue)]">
            lisbon
          </span>
        </div>
        <p className="pt-[6px] text-[15px] leading-[24px] text-[var(--v2-ink)]">
          Friday dinner at the sardine place Mina liked. Ferry to Cacilhas on Saturday morning, then
          lunch near{' '}
          {insertedLink ? (
            <>
              <span className="inline-flex items-center rounded-[5px] bg-[color-mix(in_oklab,var(--v2-word-orange)_16%,transparent)] px-[5px] py-[1px] font-medium text-[var(--v2-word-orange)]">
                {insertedLink}
              </span>
              .
            </>
          ) : (
            <span className="text-[var(--v2-word-orange)]">
              {typedText}
              <span
                aria-hidden="true"
                className="v2-caret ms-[1px] inline-block h-[16px] w-[1.5px] translate-y-[2px] bg-[var(--v2-word-orange)]"
              />
            </span>
          )}
        </p>

        {insertedLink && (
          <div className="mt-2 flex items-center justify-between rounded-[10px] border border-[var(--v2-rule)] bg-[color-mix(in_oklab,var(--v2-ink)_4%,transparent)] px-3 py-2">
            <span className="text-[12px] leading-[16px] text-[var(--v2-ink-soft)]">
              Backlink added to{' '}
              <strong className="font-medium text-[var(--v2-ink)]">{insertedLink}</strong>
            </span>
            <button
              type="button"
              onClick={() => {
                setInsertedLink(null)
                setHighlightedIndex(0)
                setStepIndex(0)
                pausedRef.current = false
              }}
              className="cursor-pointer text-[12px] font-medium text-[var(--v2-word-orange)] underline-offset-2 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--v2-green)]"
            >
              Type again
            </button>
          </div>
        )}

        {insertedLink === null && (
          <div
            aria-label="Matching notes to link"
            aria-hidden={!showMenu}
            className={`mt-1 flex w-full max-w-[300px] flex-col rounded-[12px] border border-[var(--v2-rule-strong)] bg-[var(--v2-sheet)] p-[6px] shadow-[var(--v2-obj-shadow-lift)] transition-opacity duration-150 sm:absolute sm:start-[240px] sm:top-[186px] sm:mt-0 sm:w-[300px] lg:start-[300px] ${
              showMenu ? 'opacity-100' : 'pointer-events-none invisible opacity-0'
            }`}
          >
            {WIKILINK_OPTIONS.map((option, index) => {
              const isActive = index === highlightedIndex
              const resolvedTitle =
                option.kind === 'create' ? typedQuery || option.title : option.title
              return (
                <button
                  key={option.id}
                  type="button"
                  tabIndex={showMenu ? 0 : -1}
                  aria-pressed={isActive}
                  onMouseEnter={() => setHighlightedIndex(index)}
                  onFocus={() => setHighlightedIndex(index)}
                  onClick={() => {
                    setInsertedLink(resolvedTitle)
                    pausedRef.current = true
                  }}
                  className={`flex h-[34px] w-full shrink-0 cursor-pointer items-center gap-[9px] rounded-[7px] px-[9px] text-start transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--v2-green)] ${
                    isActive
                      ? 'bg-[color-mix(in_oklab,var(--v2-word-orange)_16%,transparent)]'
                      : 'bg-transparent hover:bg-[color-mix(in_oklab,var(--v2-ink)_5%,transparent)]'
                  }`}
                >
                  <svg
                    width="14"
                    height="14"
                    viewBox="0 0 24 24"
                    aria-hidden="true"
                    className={`shrink-0 ${
                      option.kind === 'note' && isActive
                        ? 'text-[var(--v2-word-orange)]'
                        : 'text-[var(--v2-ink-faint)]'
                    }`}
                  >
                    {option.kind === 'note' ? (
                      <>
                        <path
                          d="M6 3h9l4 4v14H6z"
                          fill="none"
                          stroke="currentColor"
                          strokeWidth="1.8"
                        />
                        <path d="M14 3v5h5" fill="none" stroke="currentColor" strokeWidth="1.8" />
                      </>
                    ) : (
                      <path
                        d="M12 5v14M5 12h14"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="1.8"
                        strokeLinecap="round"
                      />
                    )}
                  </svg>
                  <span
                    className={`min-w-0 flex-1 truncate text-[13px] leading-[16px] ${
                      option.kind === 'create'
                        ? 'text-[var(--v2-ink-soft)]'
                        : isActive
                          ? 'font-medium text-[var(--v2-ink)]'
                          : 'text-[var(--v2-ink)]'
                    }`}
                  >
                    {option.kind === 'create' ? `Create “${resolvedTitle}”` : option.title}
                  </span>
                  {option.folder && (
                    <span className="shrink-0 text-[11px] leading-[14px] text-[var(--v2-ink-faint)]">
                      {option.folder}
                    </span>
                  )}
                </button>
              )
            })}
            <div className="flex h-[28px] shrink-0 items-center border-t border-[var(--v2-rule)] px-[9px]">
              <span className="text-[11px] leading-[14px] text-[var(--v2-ink-faint)]">
                Type | to name the link
              </span>
            </div>
          </div>
        )}
      </div>
    </BentoTile>
  )
}

function PropertiesTile() {
  return (
    <BentoTile
      title="Properties that work."
      description="Status, project, dates and relations, listed live by a View block."
    >
      <div className="v2-obj v2-font-ui flex flex-col px-4 py-3">
        {PROPERTY_ROWS.map((row) => (
          <div key={row.label} className="flex h-[36px] shrink-0 items-center gap-[10px]">
            <svg
              width="13"
              height="13"
              viewBox="0 0 24 24"
              aria-hidden="true"
              className="shrink-0 text-[var(--v2-ink-faint)]"
            >
              {row.circle && (
                <circle
                  cx="12"
                  cy="12"
                  r="8"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.8"
                  strokeLinecap="round"
                />
              )}
              {row.rect && (
                <rect
                  x="3"
                  y="5"
                  width="18"
                  height="16"
                  rx="2"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.8"
                  strokeLinecap="round"
                />
              )}
              <path
                d={row.iconD}
                fill="none"
                stroke="currentColor"
                strokeWidth="1.8"
                strokeLinecap="round"
              />
            </svg>
            <span className="w-[62px] shrink-0 text-[12px] leading-[16px] text-[var(--v2-ink-faint)]">
              {row.label}
            </span>
            {row.pillClass ? (
              <span
                className={`flex h-[22px] items-center gap-[5px] rounded-[6px] px-2 text-[11px] font-medium leading-[14px] ${row.pillClass}`}
              >
                {row.dot && (
                  <span className="h-[6px] w-[6px] shrink-0 rounded-[2px] bg-[var(--v2-word-blue)]" />
                )}
                <span>{row.value}</span>
              </span>
            ) : (
              <span className="text-[12px] leading-[16px] text-[var(--v2-ink)]">{row.value}</span>
            )}
          </div>
        ))}
        <div className="mt-1 flex h-[40px] shrink-0 items-center gap-2 border-t border-[var(--v2-rule)]">
          <svg
            width="13"
            height="13"
            viewBox="0 0 24 24"
            aria-hidden="true"
            className="shrink-0 text-[var(--v2-word-orange)]"
          >
            <rect
              x="3"
              y="4"
              width="18"
              height="16"
              rx="2"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.8"
            />
            <path d="M3 9h18M9 9v11" fill="none" stroke="currentColor" strokeWidth="1.8" />
          </svg>
          <span className="flex-1 text-[12px] leading-[16px] text-[var(--v2-ink)]">
            View · #travel
          </span>
          <span className="text-[12px] leading-[16px] text-[var(--v2-ink-faint)]">12 notes</span>
        </div>
      </div>
    </BentoTile>
  )
}

function GraphTile() {
  const [hoveredId, setHoveredId] = useState<string | null>(null)
  const [pinnedId, setPinnedId] = useState<string | null>(null)
  const activeId = hoveredId ?? pinnedId
  const activeNeighbors = activeId ? (GRAPH_NEIGHBORS.get(activeId) ?? null) : null

  return (
    <BentoTile
      title="See what connects."
      description="Notes, journal days, tasks and tags in one graph you can edit."
    >
      <div className="v2-obj v2-font-ui flex flex-col items-center pb-1 pt-[10px]">
        <div className="relative aspect-[310/280] w-full max-w-[292px]">
          <svg viewBox="0 0 310 280" aria-hidden="true" className="h-full w-full overflow-visible">
            {GRAPH_EDGES.map(([sourceId, targetId]) => {
              const s = GRAPH_NODE_BY_ID.get(sourceId)
              const t = GRAPH_NODE_BY_ID.get(targetId)
              if (!s || !t) return null
              const lit = activeId !== null && (sourceId === activeId || targetId === activeId)
              return (
                <line
                  key={`${sourceId}-${targetId}`}
                  x1={s.x}
                  y1={s.y}
                  x2={t.x}
                  y2={t.y}
                  stroke={lit ? 'var(--v2-ink-soft)' : 'var(--v2-rule-strong)'}
                  strokeWidth={lit ? 1.6 : 1}
                  opacity={activeId === null || lit ? 1 : 0.25}
                  className="transition-opacity duration-150"
                />
              )
            })}
            {GRAPH_NODES.map((node) => {
              const style = GRAPH_KIND_STYLES[node.kind]
              const title = node.label ?? GRAPH_NODE_TITLES[node.id] ?? node.id
              const isActive = activeId === node.id
              const isRelated = activeNeighbors === null || activeNeighbors.has(node.id)
              const showRing = activeId === null ? Boolean(node.featured) : isActive
              const pos = getGraphLabelPlacement(node)
              return (
                <g
                  key={node.id}
                  opacity={isRelated ? 1 : 0.25}
                  className="transition-opacity duration-150"
                >
                  {showRing && (
                    <circle
                      cx={node.x}
                      cy={node.y}
                      r={node.r + 6}
                      fill="none"
                      stroke={style.halo}
                      strokeWidth="5"
                    />
                  )}
                  <circle cx={node.x} cy={node.y} r={node.r} fill={style.fill} />
                  {(Boolean(node.label) || isActive) && (
                    <text
                      x={pos.x}
                      y={pos.y}
                      textAnchor={pos.anchor}
                      fill={isActive || node.featured ? 'var(--v2-ink)' : 'var(--v2-ink-soft)'}
                      fontSize="11"
                      fontWeight={isActive || node.featured ? 600 : 400}
                      className="pointer-events-none select-none"
                    >
                      {title}
                    </text>
                  )}
                </g>
              )
            })}
          </svg>
          {GRAPH_NODES.map((node) => {
            const style = GRAPH_KIND_STYLES[node.kind]
            const title = node.label ?? GRAPH_NODE_TITLES[node.id] ?? node.id
            const isPinned = pinnedId === node.id
            return (
              <button
                key={node.id}
                type="button"
                aria-pressed={isPinned}
                aria-label={`${title} (${style.legend})`}
                onMouseEnter={() => setHoveredId(node.id)}
                onMouseLeave={() => setHoveredId((prev) => (prev === node.id ? null : prev))}
                onFocus={() => setHoveredId(node.id)}
                onBlur={() => setHoveredId((prev) => (prev === node.id ? null : prev))}
                onClick={() => setPinnedId((prev) => (prev === node.id ? null : node.id))}
                style={{
                  left: `${(node.x / 310) * 100}%`,
                  top: `${(node.y / 280) * 100}%`
                }}
                className="absolute h-7 w-7 -translate-x-1/2 -translate-y-1/2 cursor-pointer rounded-full bg-transparent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--v2-green)]"
              />
            )
          })}
        </div>
        <div className="flex flex-wrap justify-center gap-3 pb-[10px] pt-[2px]">
          {GRAPH_LEGEND_KINDS.map((kind) => (
            <span key={kind} className="flex items-center gap-[5px]">
              <span
                className="h-[7px] w-[7px] shrink-0 rounded-full"
                style={{ backgroundColor: GRAPH_KIND_STYLES[kind].fill }}
              />
              <span className="text-[11px] leading-[14px] text-[var(--v2-ink-soft)]">
                {GRAPH_KIND_STYLES[kind].legend}
              </span>
            </span>
          ))}
        </div>
      </div>
    </BentoTile>
  )
}

export function V2NotesSection({ onJumpToDemo }: { onJumpToDemo: (scene: DemoSceneId) => void }) {
  return (
    <RailChapter id="v2-notes">
      <ChapterHeading line1="Write in plain files." line2="Think in links." />
      <div className="flex w-full max-w-[1080px] flex-col gap-[18px]">
        <div className="grid grid-cols-1 gap-[18px] lg:grid-cols-[714fr_348fr]">
          <WikilinkEditorTile />
          <PropertiesTile />
        </div>
        <div className="grid grid-cols-1 gap-[18px] lg:grid-cols-[348fr_714fr]">
          <GraphTile />
          <V2NotesCanvasTile />
        </div>
      </div>
      <DemoJumpButton label="Open a note in the demo" scene="notes" onJump={onJumpToDemo} />
    </RailChapter>
  )
}
