import { useRef, useState, type KeyboardEvent, type PointerEvent } from 'react'
import { BentoTile } from './V2Primitives'

type CanvasCardId = 'note' | 'task' | 'event' | 'journal'
type CanvasCardPos = { readonly x: number; readonly y: number; readonly z: number }
type CanvasDrag = {
  readonly id: CanvasCardId
  readonly pointerId: number
  readonly startX: number
  readonly startY: number
  readonly originX: number
  readonly originY: number
  readonly cardW: number
  readonly cardH: number
}

const INITIAL_CANVAS: Record<CanvasCardId, CanvasCardPos> = {
  note: { x: 28, y: 116, z: 1 },
  task: { x: 206, y: 116, z: 2 },
  event: { x: 206, y: 222, z: 3 },
  journal: { x: 446, y: 84, z: 4 }
}

const CANVAS_CARDS: readonly {
  readonly id: CanvasCardId
  readonly ariaLabel: string
  readonly boxClass: string
}[] = [
  {
    id: 'note',
    ariaLabel: 'Drag Note card: Lisbon Notes. Use arrow keys to move.',
    boxClass:
      'flex w-[166px] flex-col gap-[6px] rounded-[10px] border border-[var(--v2-rule-strong)] bg-[var(--v2-sheet)] p-3'
  },
  {
    id: 'task',
    ariaLabel: 'Drag Task card: Book the sardine place. Use arrow keys to move.',
    boxClass:
      'flex w-[162px] flex-col gap-[7px] rounded-[10px] border border-[var(--v2-rule-strong)] bg-[var(--v2-sheet)] p-3'
  },
  {
    id: 'event',
    ariaLabel: 'Drag Event card: Dinner with Mina. Use arrow keys to move.',
    boxClass:
      'flex w-[162px] gap-2 rounded-[10px] bg-[color-mix(in_oklab,var(--v2-word-blue)_16%,var(--v2-sheet))] px-3 py-[10px]'
  },
  {
    id: 'journal',
    ariaLabel: 'Drag Journal card: Saturday, Aug 8. Use arrow keys to move.',
    boxClass:
      'flex w-[148px] flex-col gap-[6px] rounded-[10px] border border-[var(--v2-rule-strong)] bg-[var(--v2-sheet)] p-3'
  }
]

function clampToCanvas(
  canvasEl: HTMLDivElement | null,
  cardW: number,
  cardH: number,
  x: number,
  y: number,
  fallbackMaxX: number
): { readonly x: number; readonly y: number } {
  const rect = canvasEl?.getBoundingClientRect()
  const maxX = rect ? Math.max(rect.width - cardW - 8, fallbackMaxX) : x
  const maxY = rect ? Math.max(rect.height - cardH - 8, 8) : y
  return {
    x: Math.min(Math.max(Math.round(x), 8), Math.round(maxX)),
    y: Math.min(Math.max(Math.round(y), 8), Math.round(maxY))
  }
}

function CanvasCardBody({ id }: { id: CanvasCardId }) {
  switch (id) {
    case 'note':
      return (
        <>
          <span className="flex items-center gap-[5px]">
            <svg width="11" height="11" viewBox="0 0 24 24" aria-hidden="true" className="shrink-0">
              <path d="M6 3h9l4 4v14H6z" fill="none" stroke="#4DB6A5" strokeWidth="2" />
            </svg>
            <span className="text-[10px] leading-[12px] text-[var(--v2-ink-faint)]">Note</span>
          </span>
          <span className="block text-[15px] font-bold leading-[18px] text-[var(--v2-ink)]">
            Lisbon Notes
          </span>
          <span className="block text-[11px] leading-[15px] text-[var(--v2-ink-soft)]">
            Alfama at sunset. Tram 28 early, before the crowds.
          </span>
        </>
      )
    case 'task':
      return (
        <>
          <span className="block text-[13px] font-semibold leading-[17px] text-[var(--v2-ink)]">
            Book the sardine place
          </span>
          <span className="flex gap-[5px]">
            <span className="flex h-[18px] items-center rounded-[5px] bg-[color-mix(in_oklab,var(--v2-word-orange)_18%,transparent)] px-[6px] text-[10px] leading-[12px] text-[var(--v2-word-orange)]">
              High
            </span>
            <span className="flex h-[18px] items-center rounded-[5px] bg-[color-mix(in_oklab,var(--v2-ink)_8%,transparent)] px-[6px] text-[10px] leading-[12px] text-[var(--v2-ink-soft)]">
              Fri
            </span>
          </span>
        </>
      )
    case 'event':
      return (
        <>
          <span className="h-8 w-[3px] shrink-0 rounded-[2px] bg-[var(--v2-word-blue)]" />
          <span className="flex flex-col gap-[2px]">
            <span className="block text-[12px] font-semibold leading-[16px] text-[var(--v2-ink)]">
              Dinner with Mina
            </span>
            <span className="block text-[10px] leading-[12px] text-[var(--v2-word-blue)]">
              Fri · 8:00 PM
            </span>
          </span>
        </>
      )
    case 'journal':
      return (
        <>
          <span className="flex items-center gap-[5px]">
            <svg width="11" height="11" viewBox="0 0 24 24" aria-hidden="true" className="shrink-0">
              <rect
                x="3"
                y="5"
                width="18"
                height="16"
                rx="2"
                fill="none"
                stroke="#8B7CF6"
                strokeWidth="2"
              />
            </svg>
            <span className="text-[10px] leading-[12px] text-[var(--v2-ink-faint)]">Journal</span>
          </span>
          <span className="block text-[14px] font-bold leading-[18px] text-[var(--v2-ink)]">
            Saturday, Aug 8
          </span>
          <span className="block text-[11px] leading-[15px] text-[var(--v2-ink-soft)]">
            Ferry first, then food.
          </span>
        </>
      )
    default: {
      const _exhaustive: never = id
      return _exhaustive
    }
  }
}

export function V2NotesCanvasTile() {
  const [positions, setPositions] = useState<Record<CanvasCardId, CanvasCardPos>>(INITIAL_CANVAS)
  const [draggingId, setDraggingId] = useState<CanvasCardId | null>(null)
  const [hasScrolled, setHasScrolled] = useState(false)
  const canvasRef = useRef<HTMLDivElement | null>(null)
  const dragRef = useRef<CanvasDrag | null>(null)
  const topZRef = useRef(10)

  const hasMoved = CANVAS_CARDS.some(
    ({ id }) => positions[id].x !== INITIAL_CANVAS[id].x || positions[id].y !== INITIAL_CANVAS[id].y
  )

  const handlePointerDown = (id: CanvasCardId, event: PointerEvent<HTMLButtonElement>) => {
    if (event.pointerType === 'mouse' && event.button !== 0) return
    event.currentTarget.setPointerCapture(event.pointerId)
    const rect = event.currentTarget.getBoundingClientRect()
    const origin = positions[id]
    topZRef.current += 1
    const nextZ = topZRef.current
    dragRef.current = {
      id,
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      originX: origin.x,
      originY: origin.y,
      cardW: rect.width,
      cardH: rect.height
    }
    setDraggingId(id)
    setPositions((prev) => ({ ...prev, [id]: { ...prev[id], z: nextZ } }))
  }

  const handlePointerMove = (event: PointerEvent<HTMLButtonElement>) => {
    const drag = dragRef.current
    if (!drag || drag.pointerId !== event.pointerId) return
    const next = clampToCanvas(
      canvasRef.current,
      drag.cardW,
      drag.cardH,
      drag.originX + (event.clientX - drag.startX),
      drag.originY + (event.clientY - drag.startY),
      drag.originX
    )
    setPositions((prev) => ({ ...prev, [drag.id]: { ...prev[drag.id], ...next } }))
  }

  const handlePointerEnd = (event: PointerEvent<HTMLButtonElement>) => {
    const drag = dragRef.current
    if (!drag || drag.pointerId !== event.pointerId) return
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId)
    }
    dragRef.current = null
    setDraggingId(null)
  }

  const handleCardKeyDown = (id: CanvasCardId, event: KeyboardEvent<HTMLButtonElement>) => {
    const dx = event.key === 'ArrowLeft' ? -16 : event.key === 'ArrowRight' ? 16 : 0
    const dy = event.key === 'ArrowUp' ? -16 : event.key === 'ArrowDown' ? 16 : 0
    if (dx === 0 && dy === 0) return
    event.preventDefault()
    const rect = event.currentTarget.getBoundingClientRect()
    setPositions((prev) => {
      const current = prev[id]
      const next = clampToCanvas(
        canvasRef.current,
        rect.width,
        rect.height,
        current.x + dx,
        current.y + dy,
        current.x
      )
      return { ...prev, [id]: { ...current, ...next } }
    })
  }

  return (
    <BentoTile
      title="Think on a canvas."
      description="Every card is the real note, task or event. Edit it there, it changes everywhere."
      titleMaxWidthClass="lg:max-w-[470px]"
    >
      <div className="relative">
        <div
          onScroll={(event) => {
            if (!hasScrolled && event.currentTarget.scrollLeft > 12) setHasScrolled(true)
          }}
          className="v2-obj overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
        >
          <div
            ref={canvasRef}
            className="v2-font-ui relative h-[360px] min-w-[612px] shrink-0 overflow-hidden bg-[var(--v2-obj)] select-none"
          >
            <p className="v2-font-hand pointer-events-none absolute start-[24px] top-[18px] text-[30px] font-semibold leading-[36px] text-[var(--v2-ink)]">
              Lisbon, three days
            </p>
            {hasMoved && (
              <button
                type="button"
                onClick={() => setPositions(INITIAL_CANVAS)}
                className="absolute end-3 top-3 z-20 cursor-pointer rounded-[7px] border border-[var(--v2-rule-strong)] bg-[var(--v2-sheet)] px-2 py-1 text-[11px] font-medium text-[var(--v2-ink-soft)] shadow-[0_1px_2px_rgb(0_0_0/0.12)] transition-colors hover:border-[var(--v2-ink)] hover:text-[var(--v2-ink)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--v2-green)]"
              >
                Reset board
              </button>
            )}
            <div
              aria-hidden="true"
              className="pointer-events-none absolute start-[16px] top-[72px] h-[262px] w-[364px] rounded-[16px] border-[1.5px] border-dashed border-[var(--v2-rule-strong)]"
            />
            <p className="v2-font-hand pointer-events-none absolute start-[30px] top-[78px] text-[21px] leading-[26px] text-[var(--v2-ink-soft)]">
              Friday
            </p>
            <svg
              width="72"
              height="58"
              viewBox="0 0 84 64"
              aria-hidden="true"
              className="pointer-events-none absolute start-[376px] top-[120px] text-[var(--v2-ink-soft)]"
            >
              <path
                d="M4 54 C 30 52, 52 34, 74 12"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.6"
                strokeLinecap="round"
              />
              <path
                d="M63 10 L75 11 L72 23"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.6"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </svg>
            <p className="v2-font-hand pointer-events-none absolute start-[432px] top-[230px] w-[174px] text-[23px] leading-[25px] text-[var(--v2-word-orange)]">
              ask Mina if Sunday works for the beach
            </p>
            {CANVAS_CARDS.map(({ id, ariaLabel, boxClass }) => {
              const pos = positions[id]
              return (
                <button
                  key={id}
                  type="button"
                  aria-label={ariaLabel}
                  onPointerDown={(event) => handlePointerDown(id, event)}
                  onPointerMove={handlePointerMove}
                  onPointerUp={handlePointerEnd}
                  onPointerCancel={handlePointerEnd}
                  onKeyDown={(event) => handleCardKeyDown(id, event)}
                  style={{ transform: `translate3d(${pos.x}px, ${pos.y}px, 0)`, zIndex: pos.z }}
                  className={`absolute start-0 top-0 touch-none select-none text-start transition-shadow focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--v2-accent)] ${
                    draggingId === id
                      ? 'cursor-grabbing shadow-[0_14px_30px_-8px_rgba(20,18,16,0.22)]'
                      : 'cursor-grab hover:shadow-[0_6px_18px_-6px_rgba(20,18,16,0.14)]'
                  } ${boxClass}`}
                >
                  <CanvasCardBody id={id} />
                </button>
              )
            })}
          </div>
        </div>
        {!hasScrolled && (
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-y-0 end-0 w-10 rounded-e-[18px] bg-linear-to-l from-[var(--v2-obj)] to-transparent md:hidden"
          />
        )}
      </div>
      <p className="v2-font-ui -mt-4 text-end text-[11.5px] leading-4 text-[var(--v2-ink-faint)] md:hidden">
        {hasScrolled ? 'Drag cards to rearrange' : 'Swipe board to explore →'}
      </p>
    </BentoTile>
  )
}
