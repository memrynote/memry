import { CAPTURE_CARDS } from '../data/landing-v2-data'
import type { CaptureCardKind, CaptureCardSpec, DemoSceneId } from '../types'
import { ChapterHeading, DemoJumpButton, RailChapter } from './V2Primitives'

const VOICE_WAVEFORM_BARS: readonly (readonly [number, number, number, boolean])[] = [
  [0, 16, 8, true],
  [7, 13, 14, true],
  [14, 9, 22, true],
  [21, 14, 12, true],
  [28, 6, 28, true],
  [35, 11, 18, true],
  [42, 3, 34, true],
  [49, 10, 20, true],
  [56, 7, 26, true],
  [63, 15, 10, true],
  [70, 5, 30, true],
  [77, 12, 16, true],
  [84, 8, 24, false],
  [91, 14, 12, false],
  [98, 10, 20, false],
  [105, 16, 8, false],
  [112, 12, 16, false],
  [119, 7, 26, false],
  [126, 13, 14, false],
  [133, 15, 10, false]
]

const FABRIC_SWATCHES: readonly { readonly name: string; readonly color: string }[] = [
  { name: 'Rust velvet', color: '#B5532F' },
  { name: 'Sage linen', color: '#9BAE93' },
  { name: 'Oat bouclé', color: '#D9CBB4' },
  { name: 'Ink wool', color: '#2F3A4F' }
]

function CaptureKindIcon({ kind }: { kind: CaptureCardKind }) {
  switch (kind) {
    case 'link':
      return (
        <svg width="14" height="14" viewBox="0 0 24 24" aria-hidden="true" className="shrink-0">
          <path
            d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1"
            fill="none"
            stroke="#8B5CF6"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
          <path
            d="M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1"
            fill="none"
            stroke="#8B5CF6"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      )
    case 'voice':
      return (
        <svg width="14" height="14" viewBox="0 0 24 24" aria-hidden="true" className="shrink-0">
          <rect
            x="9"
            y="3"
            width="6"
            height="11"
            rx="3"
            fill="none"
            stroke="#F59E0B"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
          <path
            d="M5 11a7 7 0 0 0 14 0M12 18v3"
            fill="none"
            stroke="#F59E0B"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      )
    case 'clip':
      return (
        <svg width="14" height="14" viewBox="0 0 24 24" aria-hidden="true" className="shrink-0">
          <circle
            cx="6"
            cy="6"
            r="3"
            fill="none"
            stroke="#A855F7"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
          <circle
            cx="6"
            cy="18"
            r="3"
            fill="none"
            stroke="#A855F7"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
          <path
            d="M20 4 8.1 15.9M14.5 14.5 20 20M8.1 8.1 12 12"
            fill="none"
            stroke="#A855F7"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      )
    case 'image':
      return (
        <svg width="14" height="14" viewBox="0 0 24 24" aria-hidden="true" className="shrink-0">
          <rect
            x="3"
            y="4"
            width="18"
            height="16"
            rx="2"
            fill="none"
            stroke="#10B981"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
          <circle
            cx="9"
            cy="10"
            r="2"
            fill="none"
            stroke="#10B981"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
          <path
            d="m21 16-5-5-9 9"
            fill="none"
            stroke="#10B981"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      )
    case 'post':
      return (
        <svg
          width="14"
          height="14"
          viewBox="0 0 24 24"
          aria-hidden="true"
          className="shrink-0 text-[var(--v2-ink)]"
        >
          <path
            d="M4 4l16 16M20 4 4 20"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      )
    case 'pdf':
      return (
        <svg width="14" height="14" viewBox="0 0 24 24" aria-hidden="true" className="shrink-0">
          <path
            d="M6 3h9l4 4v14H6z"
            fill="none"
            stroke="#DC2626"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
          <path
            d="M14 3v5h5"
            fill="none"
            stroke="#DC2626"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      )
    default: {
      const _exhaustive: never = kind
      return _exhaustive
    }
  }
}

function CaptureCardSurface({ kind }: { kind: CaptureCardKind }) {
  switch (kind) {
    case 'link':
      return (
        <div className="v2-obj flex h-[316px] w-[228px] shrink-0 flex-col overflow-hidden">
          <div className="relative flex h-[150px] shrink-0 items-center justify-center bg-[#2A2420]">
            <div className="flex h-[32px] w-[46px] shrink-0 items-center justify-center rounded-[9px] bg-[#FF0033]">
              <svg
                width="14"
                height="14"
                viewBox="0 0 24 24"
                aria-hidden="true"
                className="shrink-0"
              >
                <path d="M7 4l13 8-13 8z" fill="#FFFFFF" />
              </svg>
            </div>
            <span className="v2-font-ui absolute bottom-2 end-[10px] rounded-[4px] bg-black/60 px-[5px] py-[2px] text-[11px] font-semibold leading-[14px] text-white">
              18:42
            </span>
          </div>
          <div className="v2-font-ui flex flex-col gap-[6px] px-4 py-[14px]">
            <p className="text-[15px] font-semibold leading-[20px] text-[var(--v2-ink)]">
              20-minute weeknight ramen
            </p>
            <p className="text-[12px] leading-[16px] text-[var(--v2-ink-faint)]">youtube.com</p>
            <p className="text-[12px] leading-[17px] text-[var(--v2-ink-soft)]">
              Miso, soft eggs, and whatever greens are left in the fridge.
            </p>
          </div>
        </div>
      )
    case 'voice':
      return (
        <div className="flex h-[316px] w-[228px] shrink-0 flex-col overflow-hidden rounded-[18px] border border-[color-mix(in_oklab,var(--v2-word-orange)_26%,transparent)] bg-[color-mix(in_oklab,var(--v2-word-orange)_12%,var(--v2-obj))] shadow-[var(--v2-obj-shadow)]">
          <div className="v2-font-ui flex flex-1 flex-col gap-4 px-[18px] py-5">
            <div className="flex items-center gap-[10px]">
              <div className="flex h-[34px] w-[34px] shrink-0 items-center justify-center rounded-full bg-[#FF671A]">
                <svg
                  width="12"
                  height="12"
                  viewBox="0 0 24 24"
                  aria-hidden="true"
                  className="shrink-0"
                >
                  <path d="M7 4l13 8-13 8z" fill="#FFFFFF" />
                </svg>
              </div>
              <svg
                width="140"
                height="40"
                viewBox="0 0 140 40"
                aria-hidden="true"
                className="shrink-0"
              >
                {VOICE_WAVEFORM_BARS.map(([x, y, height, played]) => (
                  <rect
                    key={x}
                    x={x}
                    y={y}
                    width="3.5"
                    height={height}
                    rx="1.75"
                    fill={
                      played
                        ? 'var(--v2-word-orange)'
                        : 'color-mix(in oklab, var(--v2-word-orange) 38%, transparent)'
                    }
                  />
                ))}
              </svg>
            </div>
            <p className="text-[12px] leading-[16px] text-[var(--v2-word-orange)]">
              0:42 · Transcribed on this device
            </p>
            <p className="text-[16px] leading-[23px] text-[var(--v2-ink)]">
              “Book the sardine place in Alfama for Mina’s birthday. The one with the blue tiles,
              not the one by the tram.”
            </p>
          </div>
        </div>
      )
    case 'clip':
      return (
        <div className="v2-obj flex h-[316px] w-[228px] shrink-0 flex-col overflow-hidden">
          <div className="flex flex-1 flex-col justify-between px-5 pb-5 pt-[26px]">
            <p className="v2-font-serif text-[29px] italic leading-[33px] text-[var(--v2-ink)]">
              “The best trips leave room for wandering.”
            </p>
            <div className="v2-font-ui flex flex-col gap-1">
              <p className="text-[12px] font-semibold leading-[16px] text-[var(--v2-ink)]">
                A local’s guide to Lisbon
              </p>
              <p className="text-[12px] leading-[16px] text-[var(--v2-ink-faint)]">
                Clipped from the browser
              </p>
            </div>
          </div>
        </div>
      )
    case 'image':
      return (
        <div className="v2-obj flex h-[316px] w-[228px] shrink-0 flex-col overflow-hidden">
          <div className="v2-font-ui flex flex-1 flex-col gap-3 p-[18px]">
            <p className="text-[13px] font-semibold leading-[16px] text-[var(--v2-ink)]">
              Screenshot — sofa fabrics
            </p>
            <div className="grid grid-cols-2 gap-x-3 gap-y-[14px]">
              {FABRIC_SWATCHES.map((swatch) => (
                <div key={swatch.name} className="flex flex-col gap-[6px]">
                  <div
                    className="h-[90px] w-full rounded-[10px]"
                    style={{ backgroundColor: swatch.color }}
                  />
                  <span className="text-[11px] leading-[14px] text-[var(--v2-ink-soft)]">
                    {swatch.name}
                  </span>
                </div>
              ))}
            </div>
          </div>
        </div>
      )
    case 'post':
      return (
        <div className="v2-obj flex h-[316px] w-[228px] shrink-0 flex-col overflow-hidden">
          <div className="v2-font-ui flex flex-1 flex-col gap-[14px] px-[18px] py-5">
            <div className="flex items-center gap-[10px]">
              <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-[color-mix(in_oklab,var(--v2-word-blue)_18%,transparent)] text-[14px] font-semibold leading-[18px] text-[var(--v2-word-blue)]">
                MO
              </div>
              <div className="flex flex-col">
                <span className="text-[13px] font-semibold leading-[16px] text-[var(--v2-ink)]">
                  Maya Okafor
                </span>
                <span className="text-[12px] leading-[16px] text-[var(--v2-ink-faint)]">
                  @mayawrites
                </span>
              </div>
            </div>
            <p className="text-[16px] leading-[23px] text-[var(--v2-ink)]">
              Write the messy first draft in the app you will actually open tomorrow morning. Polish
              is a second-day job.
            </p>
            <p className="text-[12px] leading-[16px] text-[var(--v2-ink-faint)]">
              9:14 AM · Nov 12
            </p>
          </div>
        </div>
      )
    case 'pdf':
      return (
        <div className="flex h-[316px] w-[228px] shrink-0 flex-col overflow-hidden rounded-[18px] border border-[var(--v2-rule)] bg-[var(--v2-tile)] shadow-[var(--v2-obj-shadow)]">
          <div className="v2-font-ui flex flex-1 flex-col px-[18px] pt-[18px]">
            <div className="flex flex-1 flex-col gap-2 rounded-t-[6px] bg-[var(--v2-obj)] px-4 py-[18px] shadow-[0_1px_2px_rgb(0_0_0/0.08)]">
              <p className="text-[13px] font-bold leading-[16px] text-[var(--v2-ink)]">
                Lease renewal — Apt. 4B
              </p>
              <p className="text-[9px] leading-[13px] text-[var(--v2-ink-soft)]">
                This renewal extends the term of the lease for twelve months beginning March 1. Rent
                is payable on the first of each month. Tenant may terminate with sixty days written
                notice. Pets remain permitted under section 7.
              </p>
              <p className="text-[9px] leading-[13px] text-[var(--v2-ink-soft)]">
                Signatures of both parties are required before February 15.
              </p>
            </div>
          </div>
          <div className="v2-font-ui flex items-center justify-between border-t border-[var(--v2-rule)] bg-[var(--v2-obj)] px-[18px] py-[10px]">
            <span className="text-[12px] font-semibold leading-[16px] text-[var(--v2-ink)]">
              lease-renewal.pdf
            </span>
            <span className="text-[12px] leading-[16px] text-[var(--v2-ink-faint)]">6 pages</span>
          </div>
        </div>
      )
    default: {
      const _exhaustive: never = kind
      return _exhaustive
    }
  }
}

function CaptureCardItem({ card }: { card: CaptureCardSpec }) {
  return (
    <article className="flex w-[228px] shrink-0 flex-col">
      <CaptureCardSurface kind={card.kind} />
      <div className="flex w-[228px] items-center gap-[7px] px-1 pt-3">
        <CaptureKindIcon kind={card.kind} />
        <span className="text-[14px] font-semibold leading-[18px] text-[var(--v2-ink)]">
          {card.label}
        </span>
        <span className="text-[14px] leading-[18px] text-[var(--v2-muted)]">{card.age}</span>
        <span className="flex-1" />
        <span className="text-[13px] leading-[16px] text-[var(--v2-word-orange)]">
          → {card.folder}
        </span>
      </div>
    </article>
  )
}

export function V2CaptureSection({ onJumpToDemo }: { onJumpToDemo: (scene: DemoSceneId) => void }) {
  return (
    <RailChapter id="v2-capture">
      <ChapterHeading line1="Catch it now." line2="Sort it later." />

      <div className="v2-marquee-viewport -mx-5 w-[calc(100%+2.5rem)] overflow-hidden px-5 py-1 sm:mx-0 sm:w-full sm:px-0">
        <div className="v2-marquee-track pe-[22px]">
          <div className="flex shrink-0 gap-[22px]">
            {CAPTURE_CARDS.map((card) => (
              <CaptureCardItem key={card.id} card={card} />
            ))}
          </div>
          <div aria-hidden="true" className="flex shrink-0 gap-[22px] motion-reduce:hidden">
            {CAPTURE_CARDS.map((card) => (
              <CaptureCardItem key={`dup-${card.id}`} card={card} />
            ))}
          </div>
        </div>
      </div>

      <DemoJumpButton label="Open the inbox in the demo" scene="inbox" onJump={onJumpToDemo} />
    </RailChapter>
  )
}
