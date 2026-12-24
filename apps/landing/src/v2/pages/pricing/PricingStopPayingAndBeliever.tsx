import { AlertCircle, CreditCard, Lock, RefreshCw, Sparkles, User } from 'lucide-react'
import { SYNC_PLAN_TIERS, type SyncPlanTier } from '@/lib/constants'
import { ChapterHeading, MemryMark, RailChapter } from '@/v2/components/V2Primitives'

const STOP_PAYING_STEPS = [
  {
    number: '1',
    badgeClass: 'bg-[var(--v2-badge-peach-bg)] text-[var(--v2-badge-peach-fg)]',
    eyebrow: 'THE DAY BILLING STOPS',
    title: 'Sync pauses everywhere.',
    body: 'Hosted sync pauses immediately and returns 402. Each device keeps its full local copy.'
  },
  {
    number: '2',
    badgeClass: 'bg-[var(--v2-badge-sage-bg)] text-[var(--v2-badge-sage-fg)]',
    eyebrow: 'EVERY DAY AFTER',
    title: 'The app keeps working.',
    body: 'Write, plan and search offline, like the Free plan. Encrypted history stays for 30 days on Plus and 365 days on Pro & Believer.'
  },
  {
    number: '3',
    badgeClass: 'bg-[var(--v2-badge-sky-bg)] text-[var(--v2-badge-sky-fg)]',
    eyebrow: 'THE DAY YOU COME BACK',
    title: 'Sync picks up again.',
    body: 'Turn it back on from Settings whenever you want your devices connected again.'
  }
] as const

const SETTINGS_NAV = [
  { label: 'Account', icon: User, active: false },
  { label: 'Sync', icon: RefreshCw, active: true },
  { label: 'Billing', icon: CreditCard, active: false },
  { label: 'AI', icon: Sparkles, active: false },
  { label: 'Security', icon: Lock, active: false }
] as const

export function PricingStopPayingSection() {
  return (
    <RailChapter id="stop-paying" bodyClassName="px-5 sm:px-8 lg:px-12 py-20 sm:py-28 lg:py-32">
      <ChapterHeading line1="Stop paying." line2="Keep every note." className="pb-12! sm:pb-16!" />

      <div className="grid w-full max-w-[1080px] grid-cols-1 gap-3 lg:grid-cols-[1.6fr_1fr]">
        {/* Left tile: Faux settings window */}
        <div className="flex flex-col justify-between gap-7 rounded-[28px] bg-[var(--v2-tile)] p-6 sm:p-7">
          <h3 className="text-[19px] font-medium leading-[1.32] tracking-[-0.015em] text-[var(--v2-ink)] sm:text-[21px]">
            Sync pauses, nothing else.{' '}
            <span className="text-[var(--v2-ink-soft)]">
              The app tells you why and how to turn it back on. Your vault stays open and editable.
            </span>
          </h3>

          <div
            aria-hidden="true"
            className="flex min-h-[296px] overflow-hidden rounded-[16px] border border-[var(--v2-rule)] bg-[var(--v2-sheet)] shadow-[var(--v2-obj-shadow)]"
          >
            <div className="hidden w-[160px] shrink-0 flex-col gap-0.5 border-e border-[var(--v2-rule)] bg-[var(--v2-surface-subtle)] px-2.5 py-4 sm:flex">
              <span className="px-2.5 pb-2 text-[10.5px] font-semibold uppercase tracking-[0.06em] text-[var(--v2-ink-faint)]">
                Settings
              </span>
              {SETTINGS_NAV.map((item) => {
                const Icon = item.icon
                return (
                  <div
                    key={item.label}
                    className={`flex h-7.5 items-center gap-2 rounded-[7px] px-2.5 text-[12.5px] ${
                      item.active
                        ? 'bg-[var(--v2-tile)] font-medium text-[var(--v2-ink)]'
                        : 'text-[var(--v2-ink-soft)]'
                    }`}
                  >
                    <Icon className="size-3.5 shrink-0" strokeWidth={1.8} />
                    <span>{item.label}</span>
                  </div>
                )
              })}
            </div>

            <div className="flex flex-1 flex-col gap-4 p-5 sm:p-6">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[15px] font-semibold text-[var(--v2-ink)]">Sync</span>
                <span className="inline-flex h-6 items-center gap-1.5 rounded-full border border-[var(--v2-badge-warm-border)] bg-[var(--v2-badge-peach-bg)] px-2.5 text-[11.5px] font-medium text-[var(--v2-badge-peach-fg)]">
                  <span className="size-1.5 rounded-full bg-current" />
                  Paused
                </span>
              </div>

              <div className="flex items-start gap-2.5 rounded-[10px] border border-[var(--v2-badge-warm-border)] bg-[var(--v2-badge-warm-bg)] px-3.5 py-3 text-[12.5px] leading-4.5 text-[var(--v2-badge-warm-fg)]">
                <AlertCircle className="mt-0.5 size-4 shrink-0" strokeWidth={2} />
                <span>A paid Sync plan is required to use hosted encrypted sync.</span>
              </div>

              <div className="flex flex-col gap-1.5">
                <div className="flex items-center justify-between text-[12px]">
                  <span className="text-[var(--v2-ink-soft)]">Encrypted storage</span>
                  <span className="text-[var(--v2-ink-faint)]">3.2 GB of 10 GB used</span>
                </div>
                <div className="h-1.5 w-full overflow-hidden rounded-full bg-[var(--v2-tile)]">
                  <div className="h-full w-[32%] rounded-full bg-[var(--v2-ink-faint)]" />
                </div>
              </div>

              <div className="divide-y divide-[var(--v2-rule)] border-t border-[var(--v2-rule)] text-[12.5px]">
                <div className="flex h-8.5 items-center justify-between">
                  <span className="text-[var(--v2-ink)]">This Mac</span>
                  <span className="text-[11.5px] font-medium text-[var(--v2-green)]">
                    Working offline
                  </span>
                </div>
                <div className="flex h-8.5 items-center justify-between">
                  <span className="text-[var(--v2-ink)]">Work PC</span>
                  <span className="text-[11.5px] font-medium text-[var(--v2-green)]">
                    Working offline
                  </span>
                </div>
              </div>

              <div className="flex flex-wrap gap-2 pt-0.5">
                <span className="inline-flex h-8 items-center rounded-[8px] bg-[var(--v2-ink)] px-3.5 text-[12.5px] font-medium text-[var(--v2-paper)]">
                  Unlock Sync
                </span>
                <span className="inline-flex h-8 items-center rounded-[8px] border border-[var(--v2-rule-strong)] px-3.5 text-[12.5px] font-medium text-[var(--v2-ink)]">
                  Manage billing
                </span>
              </div>
            </div>
          </div>
        </div>

        {/* Right tile: 3-state timeline */}
        <div className="flex flex-col justify-between gap-7 rounded-[28px] bg-[var(--v2-tile)] p-6 sm:p-7">
          <h3 className="text-[19px] font-medium leading-[1.32] tracking-[-0.015em] text-[var(--v2-ink)] sm:text-[21px]">
            No cliff.{' '}
            <span className="text-[var(--v2-ink-soft)]">
              Three states, and none of them lock you out.
            </span>
          </h3>

          <ol className="flex flex-col">
            {STOP_PAYING_STEPS.map((step, idx) => (
              <li key={step.number} className="flex gap-4">
                <div className="flex flex-col items-center gap-1.5">
                  <span
                    className={`flex size-7.5 shrink-0 items-center justify-center rounded-full text-[13.5px] font-semibold ${step.badgeClass}`}
                  >
                    {step.number}
                  </span>
                  {idx < STOP_PAYING_STEPS.length - 1 && (
                    <span
                      aria-hidden="true"
                      className="min-h-14 w-[1.5px] flex-1 bg-[var(--v2-rule-strong)]"
                    />
                  )}
                </div>
                <div className="flex flex-col gap-1 pb-6 pt-0.5 text-start last:pb-0">
                  <span className="text-[12px] font-semibold uppercase tracking-[0.05em] text-[var(--v2-ink-faint)]">
                    {step.eyebrow}
                  </span>
                  <h4 className="text-[17px] font-medium leading-6 text-[var(--v2-ink)]">
                    {step.title}
                  </h4>
                  <p className="text-[14.5px] leading-5.5 text-[var(--v2-ink-soft)]">{step.body}</p>
                </div>
              </li>
            ))}
          </ol>
        </div>
      </div>
    </RailChapter>
  )
}

export function PricingBelieverSection({
  onCheckout
}: {
  onCheckout: (tier: SyncPlanTier) => void
}) {
  const believerTier = SYNC_PLAN_TIERS.find((t) => t.id === 'believer')

  return (
    <RailChapter id="believer" bodyClassName="px-5 sm:px-8 lg:px-12 py-20 sm:py-28 lg:py-32">
      <div
        className="grid w-full max-w-[1080px] grid-cols-1 gap-10 rounded-[28px] bg-[#141210] p-7 text-start text-[#F2EDE6] sm:p-12 lg:grid-cols-[1.35fr_1fr] lg:gap-16 lg:p-16"
        style={{
          backgroundImage:
            'radial-gradient(ellipse 50% 70% at 85% 30%, rgb(255 150 80 / 0.15) 0%, transparent 70%)'
        }}
      >
        <div className="flex flex-col items-start">
          <span className="inline-flex h-6 items-center rounded-[7px] bg-[#2A2420] px-2.5 text-[12.5px] font-semibold text-[#FFB38A]">
            Believer · limited slots
          </span>

          <h2 className="mt-5 flex flex-col text-[clamp(2rem,4vw,3.25rem)] font-semibold leading-[1.08] tracking-[-0.04em]">
            <span className="text-[#F2EDE6]">Pay $500 once.</span>
            <span className="text-[#8E877F]">Keep it independent.</span>
          </h2>

          <p className="mt-6 max-w-[30rem] text-[16px] leading-[1.6] text-[#BDB5AB] sm:text-[17px]">
            Everything in Pro, 50 GB of encrypted sync, unlimited vaults, early access and your name
            in the credits. Your payment goes straight into building memrynote.
          </p>

          <p className="mt-4 max-w-[30rem] text-[14.5px] leading-[1.55] text-[#8E877F]">
            Rather spread it out? Email{' '}
            <a
              href="mailto:billing@memrynote.com?subject=Believer%20installments"
              className="text-[#FFB38A] underline decoration-[#FFB38A]/40 underline-offset-4 transition-colors hover:decoration-[#FFB38A]"
            >
              billing@memrynote.com
            </a>{' '}
            and pay in monthly installments.
          </p>

          {believerTier && (
            <button
              type="button"
              onClick={() => onCheckout(believerTier)}
              className="mt-8 inline-flex h-12 cursor-pointer items-center justify-center rounded-[12px] bg-[#F2EDE6] px-6 text-[15.5px] font-medium text-[#141210] transition-opacity hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--v2-accent)] focus-visible:ring-offset-2 focus-visible:ring-offset-[#141210]"
            >
              Become a Believer
            </button>
          )}
        </div>

        <div className="flex flex-col justify-between gap-8 border-t border-white/10 pt-8 lg:border-t-0 lg:pt-2">
          <MemryMark width={56} height={46} className="hidden lg:block" />

          <figure className="flex flex-col gap-5">
            <blockquote className="text-[20px] font-medium leading-[1.4] tracking-[-0.02em] text-[#F2EDE6] sm:text-[23px]">
              “Indie software lives or dies on the people who back it early. Believers keep
              memrynote independent.”
            </blockquote>
            <figcaption className="flex items-center gap-3">
              <img
                src="/founder-h4yfans.jpg"
                alt="Kaan, founder of memrynote"
                width={36}
                height={36}
                className="size-9 shrink-0 rounded-full object-cover ring-1 ring-white/15"
              />
              <div className="flex flex-col">
                <span className="text-[14.5px] font-semibold leading-4.5 text-[#F2EDE6]">Kaan</span>
                <span className="text-[13px] leading-4 text-[#8E877F]">Founder, memrynote</span>
              </div>
            </figcaption>
          </figure>
        </div>
      </div>
    </RailChapter>
  )
}
