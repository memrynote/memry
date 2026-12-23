import { useState } from 'react'
import { GRAPH_EDGES, GRAPH_NODES } from '@/v2/data/landing-v2-data'
import type { GraphNode, GraphNodeKind } from '@/v2/types'
import { V2NotesCanvasTile } from '@/v2/components/V2NotesCanvasTile'
import { BentoTile, ChapterHeading, RailChapter } from '@/v2/components/V2Primitives'

type WikilinkSuggestion = {
  readonly id: string
  readonly title: string
  readonly meta: string | null
  readonly kind: 'note' | 'create'
}

const WIKILINK_SUGGESTIONS: readonly WikilinkSuggestion[] = [
  { id: 'tasca', title: 'Tasca do Alfama', meta: 'alias: sardine place', kind: 'note' },
  { id: 'sardines', title: 'Sardines, three ways', meta: 'recipes', kind: 'note' },
  { id: 'create', title: 'sard', meta: null, kind: 'create' }
]

const RENAME_TARGETS = ['Tasca do Alfama', 'O Pescador', 'Alfama Sardine Bar'] as const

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

function getGraphLabelPlacement(node: GraphNode): {
  readonly x: number
  readonly y: number
  readonly anchor: 'start' | 'end'
} {
  return node.id === 'sardines' || node.x >= 275
    ? { x: node.x - node.r - 6, y: node.y + 4, anchor: 'end' }
    : { x: node.x + node.r + 6, y: node.y + 4, anchor: 'start' }
}

function LinkAsYouTypeTile() {
  const [highlightedIndex, setHighlightedIndex] = useState(0)
  const [insertedTitle, setInsertedTitle] = useState<string | null>(null)

  return (
    <BentoTile
      title="Link as you type."
      description="Type [[ and pick a note by its title or an alias. In the file it stays a plain [[wikilink]]."
      titleMaxWidthClass="lg:max-w-[470px]"
    >
      <div className="v2-obj v2-font-ui relative flex min-h-[300px] flex-col gap-3 px-5 py-5 sm:px-8 sm:py-6">
        <p className="text-[12px] leading-4 text-[var(--v2-ink-faint)]">2026 / August / 7</p>
        <h4 className="v2-font-heading text-[24px] font-medium leading-[30px] tracking-[-0.02em] text-[var(--v2-ink)] sm:text-[28px] sm:leading-[34px]">
          Friday, August 7
        </h4>
        <p className="max-w-[540px] pt-1 text-[15px] leading-6 text-[var(--v2-ink)]">
          First morning in Lisbon. Slept badly, walked it off along the river. Dinner with Mina at
          the{' '}
          {insertedTitle ? (
            <>
              <span className="inline-flex items-center rounded-[5px] bg-[color-mix(in_oklab,var(--v2-word-orange)_16%,transparent)] px-1.5 py-0.5 font-medium text-[var(--v2-word-orange)]">
                [[{insertedTitle}]]
              </span>
              .
            </>
          ) : (
            <span className="font-medium text-[var(--v2-word-orange)]">
              [[sard
              <span
                aria-hidden="true"
                className="v2-caret ms-[1px] inline-block h-[15px] w-[1.5px] translate-y-[2px] bg-[var(--v2-word-orange)]"
              />
            </span>
          )}
        </p>

        {insertedTitle ? (
          <div className="mt-auto flex flex-wrap items-center justify-between gap-2 rounded-[10px] border border-[var(--v2-rule)] bg-[color-mix(in_oklab,var(--v2-ink)_4%,transparent)] px-3 py-2">
            <span className="text-[12px] leading-4 text-[var(--v2-ink-soft)]">
              Saved as{' '}
              <code className="v2-font-mono text-[var(--v2-ink)]">[[{insertedTitle}]]</code> in the
              file
            </span>
            <button
              type="button"
              onClick={() => {
                setInsertedTitle(null)
                setHighlightedIndex(0)
              }}
              className="cursor-pointer text-[12px] font-medium text-[var(--v2-word-orange)] underline-offset-2 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--v2-green)]"
            >
              Reset
            </button>
          </div>
        ) : (
          <div
            aria-label="Matching notes to link"
            className="mt-2 flex w-full max-w-[320px] flex-col rounded-[12px] border border-[var(--v2-rule-strong)] bg-[var(--v2-sheet)] p-1.5 shadow-[var(--v2-obj-shadow-lift)] sm:ms-auto"
          >
            {WIKILINK_SUGGESTIONS.map((item, idx) => {
              const isActive = idx === highlightedIndex
              return (
                <button
                  key={item.id}
                  type="button"
                  aria-pressed={isActive}
                  onMouseEnter={() => setHighlightedIndex(idx)}
                  onFocus={() => setHighlightedIndex(idx)}
                  onClick={() => setInsertedTitle(item.title)}
                  className={`flex h-[34px] w-full cursor-pointer items-center gap-2 rounded-[7px] px-2.5 text-start transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--v2-green)] ${
                    isActive
                      ? 'bg-[color-mix(in_oklab,var(--v2-word-orange)_16%,transparent)]'
                      : 'hover:bg-[color-mix(in_oklab,var(--v2-ink)_5%,transparent)]'
                  }`}
                >
                  <svg
                    width="14"
                    height="14"
                    viewBox="0 0 24 24"
                    aria-hidden="true"
                    className={`shrink-0 ${
                      item.kind === 'note' && isActive
                        ? 'text-[var(--v2-word-orange)]'
                        : 'text-[var(--v2-ink-faint)]'
                    }`}
                  >
                    {item.kind === 'note' ? (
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
                    className={`min-w-0 flex-1 truncate text-[13px] leading-4 ${
                      item.kind === 'create'
                        ? 'text-[var(--v2-ink-soft)]'
                        : isActive
                          ? 'font-medium text-[var(--v2-ink)]'
                          : 'text-[var(--v2-ink)]'
                    }`}
                  >
                    {item.kind === 'create' ? `Create “${item.title}”` : item.title}
                  </span>
                  {item.meta && (
                    <span className="shrink-0 text-[11px] leading-3.5 text-[var(--v2-ink-faint)]">
                      {item.meta}
                    </span>
                  )}
                </button>
              )
            })}
          </div>
        )}
      </div>
    </BentoTile>
  )
}

function RenameFreelyTile() {
  const [targetIndex, setTargetIndex] = useState(0)
  const newName = RENAME_TARGETS[targetIndex] ?? RENAME_TARGETS[0]

  return (
    <BentoTile
      title="Rename freely."
      description="Rename a note and every link to it across the vault is rewritten in the files."
    >
      <div className="v2-obj v2-font-ui flex flex-col overflow-hidden pb-3">
        <div className="flex items-center justify-between gap-2 border-b border-[var(--v2-rule)] px-4 py-3.5">
          <div className="flex flex-col gap-1">
            <span className="text-[11px] leading-3.5 text-[var(--v2-ink-faint)]">Rename note</span>
            <div className="flex flex-wrap items-center gap-1.5 text-[13px] leading-4">
              <span className="text-[var(--v2-ink-faint)] line-through">sardine place</span>
              <svg
                width="12"
                height="12"
                viewBox="0 0 24 24"
                aria-hidden="true"
                className="shrink-0 text-[var(--v2-ink-faint)] rtl:rotate-180"
              >
                <path
                  d="M5 12h14M13 6l6 6-6 6"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                />
              </svg>
              <span className="font-semibold text-[var(--v2-ink)]">{newName}</span>
            </div>
          </div>
          <button
            type="button"
            onClick={() => setTargetIndex((prev) => (prev + 1) % RENAME_TARGETS.length)}
            className="shrink-0 cursor-pointer rounded-[7px] border border-[var(--v2-rule-strong)] bg-[var(--v2-surface-subtle)] px-2 py-1 text-[11px] font-medium text-[var(--v2-ink-soft)] transition-colors hover:text-[var(--v2-ink)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--v2-green)]"
          >
            Try rename
          </button>
        </div>

        {[
          { path: 'journal/2026-08-07.md', prefix: 'Dinner at the ' },
          { path: 'travel/Lisbon weekend.md', prefix: 'Friday dinner at the ' }
        ].map((file) => (
          <div key={file.path} className="flex flex-col">
            <div className="flex items-center gap-2 px-4 pb-1.5 pt-2.5">
              <svg
                width="13"
                height="13"
                viewBox="0 0 24 24"
                aria-hidden="true"
                className="shrink-0 text-[var(--v2-ink-faint)]"
              >
                <path d="M6 3h9l4 4v14H6z" fill="none" stroke="currentColor" strokeWidth="1.8" />
                <path d="M14 3v5h5" fill="none" stroke="currentColor" strokeWidth="1.8" />
              </svg>
              <span className="v2-font-mono truncate text-[11px] leading-3.5 text-[var(--v2-ink-soft)]">
                {file.path}
              </span>
            </div>
            <div className="v2-font-mono flex gap-2.5 bg-[color-mix(in_oklab,var(--v2-word-red)_12%,transparent)] px-3 py-1 text-[11.5px] leading-[18px]">
              <span className="w-2.5 shrink-0 text-[var(--v2-word-red)]">−</span>
              <span className="truncate text-[var(--v2-ink)]">{file.prefix}[[sardine place]]</span>
            </div>
            <div className="v2-font-mono flex gap-2.5 bg-[color-mix(in_oklab,var(--v2-word-green)_14%,transparent)] px-3 py-1 text-[11.5px] leading-[18px]">
              <span className="w-2.5 shrink-0 text-[var(--v2-word-green)]">+</span>
              <span className="truncate text-[var(--v2-ink)]">
                {file.prefix}[[{newName}]]
              </span>
            </div>
          </div>
        ))}
      </div>
    </BentoTile>
  )
}

function NotesGraphTile() {
  const [hoveredId, setHoveredId] = useState<string | null>(null)
  const [pinnedId, setPinnedId] = useState<string | null>(null)
  const activeId = hoveredId ?? pinnedId
  const activeNeighbors = activeId ? (GRAPH_NEIGHBORS.get(activeId) ?? null) : null

  return (
    <BentoTile
      title="See what connects."
      description="Notes, journal days, tasks and tags in one graph you can edit."
    >
      <div className="v2-obj v2-font-ui flex flex-col items-center pb-1 pt-2.5">
        <div className="relative aspect-[310/280] w-full max-w-[292px]">
          <svg viewBox="0 0 310 280" aria-hidden="true" className="size-full overflow-visible">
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
                className="absolute size-7 -translate-x-1/2 -translate-y-1/2 cursor-pointer rounded-full bg-transparent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--v2-green)]"
              />
            )
          })}
        </div>
        <div className="flex flex-wrap justify-center gap-3 pb-2.5 pt-0.5">
          {GRAPH_LEGEND_KINDS.map((kind) => (
            <span key={kind} className="flex items-center gap-[5px]">
              <span
                className="size-[7px] shrink-0 rounded-full"
                style={{ backgroundColor: GRAPH_KIND_STYLES[kind].fill }}
              />
              <span className="text-[11px] leading-3.5 text-[var(--v2-ink-soft)]">
                {GRAPH_KIND_STYLES[kind].legend}
              </span>
            </span>
          ))}
        </div>
      </div>
    </BentoTile>
  )
}

export function NotesLinksBento() {
  return (
    <RailChapter id="notes-links">
      <ChapterHeading line1="Type [[ to connect." line2="Rename without breaking." />
      <div className="flex w-full max-w-[1080px] flex-col gap-3">
        <div className="grid grid-cols-1 gap-3 lg:grid-cols-[660fr_408fr]">
          <LinkAsYouTypeTile />
          <RenameFreelyTile />
        </div>
        <div className="grid grid-cols-1 gap-3 lg:grid-cols-[348fr_714fr]">
          <NotesGraphTile />
          <V2NotesCanvasTile />
        </div>
      </div>
    </RailChapter>
  )
}
