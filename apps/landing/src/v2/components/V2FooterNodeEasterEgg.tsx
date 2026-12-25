import { useEffect, useRef, useState } from 'react'
import {
  CONSTELLATION_EDGES,
  CONSTELLATION_INCIDENT_NODES_BY_ID,
  CONSTELLATION_KIND_STYLES,
  CONSTELLATION_NEIGHBORS_BY_ID,
  CONSTELLATION_NODE_BY_ID,
  CONSTELLATION_NODES,
  CONSTELLATION_VIEW_H,
  CONSTELLATION_VIEW_W
} from '../data/footer-constellation-data'
import { useFooterOverscroll } from '../lib/use-footer-overscroll'

type SignalPulse = {
  readonly id: number
  readonly originId: string
}

const PULSE_DURATION_MS = 900

export function V2FooterNodeEasterEgg() {
  const { state, reducedMotion, toggleBloom } = useFooterOverscroll()
  const [hoveredId, setHoveredId] = useState<string | null>(null)
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [pulses, setPulses] = useState<readonly SignalPulse[]>([])

  const nextPulseIdRef = useRef(1)
  const pulseTimersRef = useRef<Set<number>>(new Set())

  useEffect(() => {
    const timers = pulseTimersRef.current
    return () => {
      for (const id of timers) window.clearTimeout(id)
      timers.clear()
    }
  }, [])

  const isBloomed = state.phase === 'bloomed'
  const activeNodeId = isBloomed ? (hoveredId ?? selectedId) : null
  const activeNode = activeNodeId ? (CONSTELLATION_NODE_BY_ID.get(activeNodeId) ?? null) : null
  const activeNeighbors = activeNodeId
    ? (CONSTELLATION_NEIGHBORS_BY_ID.get(activeNodeId) ?? null)
    : null
  const activeBacklinkCount = activeNeighbors ? Math.max(0, activeNeighbors.size - 1) : 0
  const awakenedCount = isBloomed
    ? CONSTELLATION_NODES.length
    : CONSTELLATION_NODES.filter((node) => state.charge >= node.threshold).length

  const handleToggleBloom = () => {
    setHoveredId(null)
    setSelectedId(null)
    toggleBloom()
  }

  const handleNodeClick = (nodeId: string) => {
    setSelectedId((prev) => (prev === nodeId ? null : nodeId))
    if (reducedMotion) return

    const pulseId = nextPulseIdRef.current++
    setPulses((prev) => [...prev, { id: pulseId, originId: nodeId }])

    const timerId = window.setTimeout(() => {
      pulseTimersRef.current.delete(timerId)
      setPulses((prev) => prev.filter((pulse) => pulse.id !== pulseId))
    }, PULSE_DURATION_MS)
    pulseTimersRef.current.add(timerId)
  }

  const hubNode = CONSTELLATION_NODE_BY_ID.get('vault')
  const wordmarkAlpha = (0.085 + state.charge * 0.075).toFixed(3)

  return (
    <div className="relative mt-6 w-full pt-4 sm:mt-8 sm:pt-6">
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 z-0 transition-opacity duration-300"
        style={{
          opacity: Number((state.charge * 0.42).toFixed(3)),
          background:
            'radial-gradient(64% 92% at 50% 100%, rgb(255 103 26 / 0.48) 0%, rgb(242 166 90 / 0.2) 42%, transparent 78%)'
        }}
      />

      <div className="relative z-[4] mx-auto flex min-h-[28px] w-full max-w-[1176px] items-center justify-center px-5 pb-2 sm:px-6">
        {state.phase === 'idle' && (
          <button
            type="button"
            onClick={handleToggleBloom}
            className="v2-font-mono inline-flex cursor-pointer items-center gap-2 rounded-full px-3 py-1 text-[11px] tracking-[0.02em] text-[#6F6A65] transition-colors hover:text-[#CFC7BD] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--v2-green)]"
          >
            <span aria-hidden="true" className="size-1.5 rounded-full bg-[#FF671A]/75" />
            <span>Keep scrolling ↓</span>
          </button>
        )}

        {state.phase === 'charging' && (
          <div
            aria-live="polite"
            className="v2-font-mono inline-flex items-center gap-2.5 text-[11px] tracking-[0.02em] text-[#A39E98]"
          >
            <span
              aria-hidden="true"
              className="h-[2px] w-14 overflow-hidden rounded-full bg-white/10"
            >
              <span
                className="block h-full w-full origin-left bg-[#FF671A] rtl:origin-right"
                style={{ transform: `scaleX(${state.charge.toFixed(3)})` }}
              />
            </span>
            <span>
              {String(awakenedCount).padStart(2, '0')} / {CONSTELLATION_NODES.length} nodes linked ·
              keep scrolling
            </span>
          </div>
        )}

        {isBloomed && (
          <div className="v2-font-mono flex flex-wrap items-center justify-center gap-x-3 gap-y-1.5 text-center text-[11px] tracking-[0.02em] text-[#CFC7BD]">
            <span aria-live="polite">
              {activeNode
                ? `${activeNode.label} · ${activeBacklinkCount} ${activeBacklinkCount === 1 ? 'backlink' : 'backlinks'}`
                : `${CONSTELLATION_NODES.length} nodes · ${CONSTELLATION_EDGES.length} backlinks · local-first, even past the edge`}
            </span>
            <button
              type="button"
              onClick={handleToggleBloom}
              className="cursor-pointer rounded-full border border-white/10 px-2.5 py-0.5 text-[11px] text-[#8A8279] transition-colors hover:border-white/25 hover:text-[#F5F0EA] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--v2-green)]"
            >
              Fold ↑
            </button>
          </div>
        )}
      </div>

      {/* Stage holding the giant faded wordmark (z-[1], beneath footer's z-[2] dot-grid) and constellation (z-[3]) */}
      <div className="relative flex min-h-[132px] w-full items-end justify-center sm:min-h-[188px] lg:min-h-[246px]">
        <p
          aria-hidden="true"
          className="pointer-events-none relative z-[1] w-full select-none overflow-hidden px-4 pb-2 pt-4 text-center font-medium leading-[0.88] tracking-[-0.04em] [mask-image:linear-gradient(to_bottom,black_18%,transparent_86%)] [-webkit-mask-image:linear-gradient(to_bottom,black_18%,transparent_86%)]"
          style={{
            fontSize: 'clamp(52px, 18.4vw, 232px)',
            color: `rgb(245 240 234 / ${wordmarkAlpha})`,
            transform: reducedMotion ? undefined : `translateY(${(-state.charge * 6).toFixed(2)}px)`
          }}
        >
          memrynote
        </p>

        <div
          dir="ltr"
          className={`absolute inset-0 z-[3] mx-auto flex w-full max-w-[1120px] items-center justify-center overflow-hidden px-3 transition-opacity duration-200 sm:overflow-visible sm:px-6 ${
            state.charge > 0 ? 'opacity-100' : 'pointer-events-none opacity-0'
          }`}
        >
          <div className="relative aspect-[1120/260] w-[660px] shrink-0 sm:w-full">
            <svg
              viewBox={`0 0 ${CONSTELLATION_VIEW_W} ${CONSTELLATION_VIEW_H}`}
              aria-hidden="true"
              className="h-full w-full overflow-visible"
            >
              {isBloomed && hubNode && state.bloomCount > 0 && (
                <circle
                  key={`ripple-${state.bloomCount}`}
                  cx={hubNode.x}
                  cy={hubNode.y}
                  r={18}
                  fill="none"
                  stroke="#FF671A"
                  strokeWidth="1.5"
                  className="v2-constellation-ripple"
                />
              )}

              {CONSTELLATION_EDGES.map(([sourceId, targetId]) => {
                const source = CONSTELLATION_NODE_BY_ID.get(sourceId)
                const target = CONSTELLATION_NODE_BY_ID.get(targetId)
                if (!source || !target) return null

                const startThreshold = Math.min(source.threshold, target.threshold)
                const endThreshold = Math.max(source.threshold, target.threshold)
                const edgeSpan = Math.max(0.14, endThreshold - startThreshold + 0.08)
                const progress = isBloomed
                  ? 1
                  : Math.max(0, Math.min(1, (state.charge - startThreshold) / edgeSpan))
                if (progress <= 0) return null

                const isHighlighted =
                  activeNodeId !== null && (sourceId === activeNodeId || targetId === activeNodeId)

                return (
                  <line
                    key={`${sourceId}-${targetId}`}
                    x1={source.x}
                    y1={source.y}
                    x2={target.x}
                    y2={target.y}
                    pathLength={1}
                    strokeDasharray={1}
                    strokeDashoffset={1 - progress}
                    stroke={isHighlighted ? '#FF894D' : 'rgb(245 240 234 / 0.24)'}
                    strokeWidth={isHighlighted ? 1.7 : 1.1}
                    opacity={activeNodeId === null || isHighlighted ? 1 : 0.2}
                    className="transition-[opacity,stroke] duration-150"
                  />
                )
              })}

              {pulses.map((pulse) => {
                const origin = CONSTELLATION_NODE_BY_ID.get(pulse.originId)
                const targets = CONSTELLATION_INCIDENT_NODES_BY_ID.get(pulse.originId)
                if (!origin || !targets) return null
                return (
                  <g key={pulse.id}>
                    <circle
                      cx={origin.x}
                      cy={origin.y}
                      r={origin.r + 4}
                      fill="none"
                      stroke="#FF671A"
                      strokeWidth="1.6"
                      className="v2-constellation-ping"
                    />
                    {targets.map((target) => (
                      <line
                        key={`${pulse.id}-${target.id}`}
                        x1={origin.x}
                        y1={origin.y}
                        x2={target.x}
                        y2={target.y}
                        pathLength={1}
                        stroke="#FF671A"
                        strokeWidth="2.2"
                        strokeLinecap="round"
                        strokeDasharray="0.28 1"
                        className="v2-constellation-pulse"
                      />
                    ))}
                  </g>
                )
              })}

              {CONSTELLATION_NODES.map((node) => {
                const progress = isBloomed
                  ? 1
                  : Math.max(0, Math.min(1, (state.charge - node.threshold) / 0.14))
                if (progress <= 0) return null

                const style = CONSTELLATION_KIND_STYLES[node.kind]
                const isActive = activeNodeId === node.id
                const isRelated = activeNeighbors === null || activeNeighbors.has(node.id)
                const labelY =
                  node.labelPosition === 'above' ? node.y - node.r - 10 : node.y + node.r + 14

                return (
                  <g
                    key={node.id}
                    opacity={progress * (isRelated ? 1 : 0.22)}
                    className="transition-opacity duration-150"
                  >
                    <g
                      className={isBloomed ? 'v2-constellation-float' : undefined}
                      style={
                        isBloomed
                          ? {
                              animationDelay: node.floatDelay,
                              animationDuration: node.floatDuration
                            }
                          : undefined
                      }
                    >
                      <circle
                        cx={node.x}
                        cy={node.y}
                        r={isActive ? node.r + 8 : node.r + 5}
                        fill="none"
                        stroke={style.halo}
                        strokeWidth={isActive ? 4 : 2.5}
                      />
                      <circle
                        cx={node.x}
                        cy={node.y}
                        r={isActive ? node.r + 1.2 : node.r}
                        fill={style.fill}
                      />
                      <text
                        x={node.x}
                        y={labelY}
                        textAnchor="middle"
                        fill={isActive || node.kind === 'hub' ? '#F5F0EA' : '#CFC7BD'}
                        fontSize={node.kind === 'hub' ? 11.5 : 10.5}
                        fontWeight={isActive || node.kind === 'hub' ? 600 : 400}
                        fontFamily="var(--v2-font-mono)"
                        className="pointer-events-none select-none"
                      >
                        {node.label}
                      </text>
                    </g>
                  </g>
                )
              })}
            </svg>

            {isBloomed &&
              CONSTELLATION_NODES.map((node) => {
                const neighborCount = Math.max(
                  0,
                  (CONSTELLATION_NEIGHBORS_BY_ID.get(node.id)?.size ?? 1) - 1
                )
                return (
                  <button
                    key={node.id}
                    type="button"
                    aria-pressed={selectedId === node.id}
                    aria-label={`${node.label}, ${neighborCount} ${neighborCount === 1 ? 'backlink' : 'backlinks'}. Activate to pulse connections.`}
                    onMouseEnter={() => setHoveredId(node.id)}
                    onMouseLeave={() => setHoveredId((prev) => (prev === node.id ? null : prev))}
                    onFocus={() => setHoveredId(node.id)}
                    onBlur={() => setHoveredId((prev) => (prev === node.id ? null : prev))}
                    onClick={() => handleNodeClick(node.id)}
                    style={{
                      insetInlineStart: `${(node.x / CONSTELLATION_VIEW_W) * 100}%`,
                      top: `${(node.y / CONSTELLATION_VIEW_H) * 100}%`
                    }}
                    className="pointer-events-auto absolute size-8 -translate-x-1/2 -translate-y-1/2 cursor-pointer rounded-full bg-transparent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--v2-green)]"
                  />
                )
              })}
          </div>
        </div>
      </div>
    </div>
  )
}
