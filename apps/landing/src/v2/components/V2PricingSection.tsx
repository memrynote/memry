import { useState, type PointerEvent } from 'react'
import { Link } from 'react-router'
import { useDetectedOS } from '@/lib/download'
import { prefersReducedLandingMotion } from '@/lib/smooth-scroll'
import { primaryDownloadForOS } from '../data/download-options'
import { PRICING_PLANS } from '../data/landing-v2-data'
import type { PricingPlanId, PricingPlanSpec } from '../types'
import { OSBrandGlyph } from './V2DownloadSplitButton'
import { ChapterHeading, CopyLinkButton, MemryMark, RailChapter } from './V2Primitives'

type TickerTone = 'red' | 'orange' | 'green' | 'blue' | 'violet'
type TickerIconId =
  | 'sparkles'
  | 'lock'
  | 'database'
  | 'layers'
  | 'history'
  | 'bot'
  | 'plug'
  | 'file'
  | 'heart'
  | 'wifi-off'
  | 'smartphone'
  | 'download'

type PricingTickerItem = {
  readonly id: string
  readonly before?: string
  readonly badge: string
  readonly after?: string
  readonly tone: TickerTone
  readonly icon: TickerIconId
}

const PRICING_TICKER_ITEMS: readonly PricingTickerItem[] = [
  {
    id: 'free',
    before: 'Notes, tasks, journal and inbox stay',
    badge: 'free',
    tone: 'green',
    icon: 'sparkles'
  },
  {
    id: 'encrypted',
    before: 'End-to-end',
    badge: 'encrypted',
    after: 'sync, unlimited devices',
    tone: 'blue',
    icon: 'lock'
  },
  {
    id: 'storage',
    badge: '10 GB',
    after: 'of sync storage, 200 MB files',
    tone: 'green',
    icon: 'database'
  },
  {
    id: 'vaults',
    before: 'Up to',
    badge: '10 vaults',
    after: 'synced in one account',
    tone: 'orange',
    icon: 'layers'
  },
  {
    id: 'history',
    badge: '365 days',
    after: 'of version history',
    tone: 'violet',
    icon: 'history'
  },
  {
    id: 'agent',
    before: 'An',
    badge: 'AI agent',
    after: 'that uses the login you have',
    tone: 'blue',
    icon: 'bot'
  },
  {
    id: 'mcp',
    badge: 'MCP',
    after: 'server for your other tools',
    tone: 'green',
    icon: 'plug'
  },
  {
    id: 'markdown',
    before: 'Notes stay',
    badge: 'plain Markdown',
    after: 'on your disk',
    tone: 'violet',
    icon: 'file'
  },
  {
    id: 'keeps-working',
    before: 'Stop paying and the app',
    badge: 'keeps working',
    tone: 'red',
    icon: 'heart'
  },
  {
    id: 'offline',
    before: 'Works',
    badge: 'offline',
    after: 'on planes, trains and cabins',
    tone: 'orange',
    icon: 'wifi-off'
  },
  {
    id: 'devices',
    before: 'Sync across',
    badge: 'all your devices',
    tone: 'blue',
    icon: 'smartphone'
  },
  {
    id: 'export',
    badge: 'Export',
    after: 'your entire folder anytime',
    tone: 'green',
    icon: 'download'
  }
]

function TickerIcon({ icon }: { icon: TickerIconId }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className="size-[0.78em] shrink-0"
    >
      {icon === 'sparkles' && (
        <path d="M11.017 2.814a1 1 0 0 1 1.966 0l1.051 5.558a2 2 0 0 0 1.594 1.594l5.558 1.051a1 1 0 0 1 0 1.966l-5.558 1.051a2 2 0 0 0-1.594 1.594l-1.051 5.558a1 1 0 0 1-1.966 0l-1.051-5.558a2 2 0 0 0-1.594-1.594l-5.558-1.051a1 1 0 0 1 0-1.966l5.558-1.051a2 2 0 0 0 1.594-1.594z" />
      )}
      {icon === 'lock' && (
        <>
          <rect width="18" height="11" x="3" y="11" rx="2" ry="2" />
          <path d="M7 11V7a5 5 0 0 1 10 0v4" />
        </>
      )}
      {icon === 'database' && (
        <>
          <ellipse cx="12" cy="5" rx="9" ry="3" />
          <path d="M3 5v14a9 3 0 0 0 18 0V5" />
          <path d="M3 12a9 3 0 0 0 18 0" />
        </>
      )}
      {icon === 'layers' && (
        <>
          <path d="M12.83 2.18a2 2 0 0 0-1.66 0L2.6 6.08a1 1 0 0 0 0 1.83l8.58 3.91a2 2 0 0 0 1.66 0l8.58-3.9a1 1 0 0 0 0-1.83z" />
          <path d="M2 12a1 1 0 0 0 .58.91l8.6 3.91a2 2 0 0 0 1.65 0l8.58-3.9A1 1 0 0 0 22 12" />
          <path d="M2 17a1 1 0 0 0 .58.91l8.6 3.91a2 2 0 0 0 1.65 0l8.58-3.9A1 1 0 0 0 22 17" />
        </>
      )}
      {icon === 'history' && (
        <>
          <path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8" />
          <path d="M3 3v5h5" />
          <path d="M12 7v5l4 2" />
        </>
      )}
      {icon === 'bot' && (
        <>
          <path d="M12 8V4H8" />
          <rect width="16" height="12" x="4" y="8" rx="2" />
          <path d="M2 14h2M20 14h2M15 13v2M9 13v2" />
        </>
      )}
      {icon === 'plug' && (
        <>
          <path d="M12 22v-5M15 8V2M9 8V2" />
          <path d="M17 8a1 1 0 0 1 1 1v4a4 4 0 0 1-4 4h-4a4 4 0 0 1-4-4V9a1 1 0 0 1 1-1z" />
        </>
      )}
      {icon === 'file' && (
        <>
          <path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z" />
          <path d="M14 2v4a2 2 0 0 0 2 2h4M10 9H8M16 13H8M16 17H8" />
        </>
      )}
      {icon === 'heart' && (
        <path d="M19 14c1.49-1.46 3-3.21 3-5.5A5.5 5.5 0 0 0 16.5 3c-1.76 0-3 .5-4.5 2-1.5-1.5-2.74-2-4.5-2A5.5 5.5 0 0 0 2 8.5c0 2.3 1.5 4.05 3 5.5l7 7Z" />
      )}
      {icon === 'wifi-off' && (
        <>
          <path d="M12 20h.01M8.5 16.429a5 5 0 0 1 7 0M5 12.859a10 10 0 0 1 5.17-2.69M19 12.859a10 10 0 0 0-2.007-1.523M2 2l20 20" />
        </>
      )}
      {icon === 'smartphone' && (
        <>
          <rect width="14" height="20" x="5" y="2" rx="2" ry="2" />
          <path d="M12 18h.01" />
        </>
      )}
      {icon === 'download' && (
        <>
          <path d="M12 15V3M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
          <path d="m7 10 5 5 5-5" />
        </>
      )}
    </svg>
  )
}

function SteelVaultCard({ plan }: { plan: PricingPlanSpec }) {
  const [live, setLive] = useState(false)

  const handlePointerMove = (event: PointerEvent<HTMLDivElement>) => {
    if (prefersReducedLandingMotion()) return
    const rect = event.currentTarget.getBoundingClientRect()
    if (rect.width === 0 || rect.height === 0) return

    const nx = Math.max(0, Math.min(1, (event.clientX - rect.left) / rect.width))
    const ny = Math.max(0, Math.min(1, (event.clientY - rect.top) / rect.height))
    const ry = (nx - 0.5) * 24
    const rx = (0.5 - ny) * 18

    event.currentTarget.style.setProperty('--rx', `${rx.toFixed(2)}deg`)
    event.currentTarget.style.setProperty('--ry', `${ry.toFixed(2)}deg`)
    event.currentTarget.style.setProperty('--gx', `${(nx * 100).toFixed(1)}%`)
    event.currentTarget.style.setProperty('--gy', `${(ny * 100).toFixed(1)}%`)
    if (!live) setLive(true)
  }

  const handlePointerLeave = (event: PointerEvent<HTMLDivElement>) => {
    setLive(false)
    event.currentTarget.style.setProperty('--rx', '7deg')
    event.currentTarget.style.setProperty('--ry', '-16deg')
    event.currentTarget.style.setProperty('--gx', '22%')
    event.currentTarget.style.setProperty('--gy', '0%')
  }

  return (
    <div className="min-w-0 px-2 py-8 [perspective:1100px] sm:px-6 lg:py-12">
      <div
        data-live={live ? 'true' : undefined}
        onPointerMove={handlePointerMove}
        onPointerLeave={handlePointerLeave}
        className="v2-tilt flex w-full justify-center"
      >
        <div className="v2-steel v2-sheen relative flex aspect-[1.586] w-full max-w-[27rem] flex-col overflow-hidden rounded-[22px] p-5 text-start [container-type:inline-size] sm:p-7">
          <span className="v2-tilt-glare" aria-hidden="true" />
          <p className="v2-engraved relative flex items-center gap-2 text-[15px] font-medium">
            <MemryMark width={20} height={16} />
            <span>memrynote</span>
            <span className="ms-auto rounded-full px-2.5 py-1 text-[12px] leading-none shadow-[inset_0_0_0_1px_rgb(0_0_0/0.16),0_1px_0_rgb(255_255_255/0.8)]">
              {plan.badge}
            </span>
          </p>

          <p className="v2-engraved relative mt-auto flex items-baseline gap-[2.5cqw]">
            <span className="text-[19cqw] font-medium leading-[0.85] tracking-[-0.06em]">
              {plan.price}
            </span>
            <span className="text-[4.2cqw] opacity-55">{plan.cardUnit}</span>
          </p>

          <p className="v2-engraved v2-font-mono relative mt-[5cqw] text-[3.5cqw] tracking-[0.05em]">
            maple river ninety lantern ·····
          </p>
          <p className="v2-engraved relative mt-1 text-[12px] opacity-55">
            Recovery phrase · only you hold it
          </p>
        </div>
      </div>
    </div>
  )
}

function PricingFeatureList({ ariaHidden }: { ariaHidden: boolean }) {
  return (
    <ul
      aria-hidden={ariaHidden}
      className="flex flex-col gap-3 pb-3 text-start text-[15px] tracking-[-0.012em] text-[var(--v2-ink-soft)] sm:text-[16px]"
    >
      {PRICING_TICKER_ITEMS.map((item) => (
        <li key={item.id}>
          {item.before && <>{item.before} </>}
          <span className="v2-word" data-tone={item.tone}>
            <TickerIcon icon={item.icon} />
            <span>{item.badge}</span>
          </span>
          {item.after && <> {item.after}</>}
        </li>
      ))}
    </ul>
  )
}

export function V2PricingSection() {
  const os = useDetectedOS()
  const primary = primaryDownloadForOS(os)
  const [selectedPlanId, setSelectedPlanId] = useState<PricingPlanId>('plus')
  const selectedPlan = PRICING_PLANS.find((plan) => plan.id === selectedPlanId) ?? PRICING_PLANS[1]

  return (
    <RailChapter id="v2-pricing">
      <ChapterHeading line1="Free on your device." line2="Pay only for sync." />

      <div className="flex w-full max-w-[1080px] flex-col items-center rounded-[28px] bg-[var(--v2-tile)] p-6 sm:p-8 lg:p-10">
        {/* Top row: brushed steel card + scrolling vertical feature ticker */}
        <div className="grid w-full items-center gap-x-10 gap-y-8 pb-8 lg:grid-cols-2 lg:pb-10">
          <SteelVaultCard plan={selectedPlan} />

          <div className="v2-vmarquee-viewport relative h-[320px] min-w-0 overflow-hidden [mask-image:linear-gradient(to_bottom,transparent,#000_16%,#000_84%,transparent)] sm:h-[360px]">
            <div className="v2-vmarquee mx-auto w-max max-w-full">
              <PricingFeatureList ariaHidden={false} />
              <PricingFeatureList ariaHidden />
            </div>
          </div>
        </div>

        {/* Hairline divider */}
        <div className="h-px w-full bg-[var(--v2-rule)]" />

        {/* 4-plan ladder */}
        <div className="flex w-full flex-col items-center gap-5 pt-9">
          <p className="text-center text-[17px] font-medium leading-[22px] text-[var(--v2-ink)]">
            Four plans.{' '}
            <span className="text-[var(--v2-ink-soft)]">
              Same app on all of them, the difference is sync.
            </span>
          </p>

          <div className="grid w-full max-w-[780px] grid-cols-2 gap-x-4 gap-y-6 lg:grid-cols-4 lg:gap-6">
            {PRICING_PLANS.map((plan) => {
              const isSelected = plan.id === selectedPlanId
              const barColor = isSelected ? 'bg-[var(--v2-green)]' : 'bg-[var(--v2-rule-strong)]'

              return (
                <button
                  key={plan.id}
                  type="button"
                  aria-pressed={isSelected}
                  onClick={() => setSelectedPlanId(plan.id)}
                  className="-m-1 flex cursor-pointer flex-col gap-1.5 rounded-[12px] p-1 text-start transition-opacity hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--v2-green)] focus-visible:ring-offset-2"
                >
                  <span
                    className={`h-[4px] w-full shrink-0 rounded-full transition-colors ${barColor}`}
                  />
                  <span className="flex items-baseline gap-1 pt-1.5">
                    <span
                      className={`text-[24px] font-medium leading-7 tracking-[-0.03em] tabular-nums ${
                        isSelected ? 'text-[var(--v2-ink)]' : 'text-[var(--v2-ink-soft)]'
                      }`}
                    >
                      {plan.price}
                    </span>
                    {plan.unit && (
                      <span className="text-[13px] leading-4 text-[var(--v2-ink-faint)]">
                        {plan.unit}
                      </span>
                    )}
                  </span>
                  <span className="flex flex-wrap items-center gap-1.5 text-[13px] font-medium leading-4">
                    <span
                      className={
                        isSelected ? 'text-[var(--v2-word-green)]' : 'text-[var(--v2-ink)]'
                      }
                    >
                      {plan.title}
                    </span>
                    {plan.popular && (
                      <span className="rounded-full bg-[color-mix(in_oklab,var(--v2-word-green)_14%,transparent)] px-1.5 py-0.5 text-[10.5px] font-medium leading-none text-[var(--v2-word-green)]">
                        Recommended
                      </span>
                    )}
                  </span>
                  <span className="text-[12.5px] leading-[18px] text-[var(--v2-ink-soft)]">
                    {plan.line1}
                    <br />
                    {plan.line2}
                  </span>
                </button>
              )
            })}
          </div>

          <p className="text-center text-[12.5px] leading-4 text-[var(--v2-ink-faint)]">
            Yearly prices. Monthly: Plus $5, Pro $10.
          </p>
        </div>

        {/* Rainbow-glow CTA */}
        <div className="flex w-full flex-col items-center gap-3.5 pt-8">
          <Link
            to={primary.to}
            className="v2-btn-rainbow hidden h-10 w-full max-w-[340px] items-center justify-center gap-2 rounded-[0.625rem] px-5 text-[0.875rem] tracking-[-0.01em] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--v2-green)] focus-visible:ring-offset-2 lg:inline-flex"
          >
            <OSBrandGlyph kind={primary.logo} />
            <span>{primary.label}, add sync later</span>
          </Link>
          <CopyLinkButton
            label="Send this page to your computer"
            showIcon={false}
            className="w-full lg:hidden"
          />
          <p className="text-center text-[13px] leading-[18px] text-[var(--v2-ink-faint)]">
            Paid through Paddle. 14-day refund on every plan. Cancel and sync pauses, your notes
            stay.
          </p>
        </div>
      </div>
    </RailChapter>
  )
}
