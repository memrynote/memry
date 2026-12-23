import { useState, type ReactNode } from 'react'
import { Link } from 'react-router'
import { ChevronDown } from 'lucide-react'
import { V2PageShell } from './V2PageShell'
import { V2EyebrowBadge } from './V2InnerPrimitives'
import { RailChapter } from './V2Primitives'

export type V2LegalPolicyId = 'terms' | 'privacy' | 'refund'

export interface V2LegalSection {
  readonly id: string
  readonly number?: string
  readonly title: string
  readonly content: ReactNode
}

export interface V2LegalTemplateProps {
  readonly policyId: V2LegalPolicyId
  readonly badge: string
  readonly title: string
  readonly lastUpdated: string
  readonly intro: string
  readonly sections: readonly V2LegalSection[]
  readonly contactEmail?: string
}

const LEGAL_POLICIES: readonly {
  readonly id: V2LegalPolicyId
  readonly label: string
  readonly to: string
  readonly updated: string
}[] = [
  { id: 'terms', label: 'Terms of Service', to: '/terms', updated: 'May 9, 2026' },
  { id: 'privacy', label: 'Privacy Policy', to: '/privacy', updated: 'Nov 28, 2026' },
  { id: 'refund', label: 'Refund Policy', to: '/refund', updated: 'Jul 10, 2026' }
]

const LEGAL_BODY_CLASS = [
  'flex flex-col gap-10 text-[16px] leading-[1.7] text-[var(--v2-ink-soft)] sm:text-[17px]',
  '[&_h3]:mt-5 [&_h3]:mb-2 [&_h3]:text-[18px] [&_h3]:font-medium [&_h3]:leading-[1.35] [&_h3]:tracking-[-0.015em] [&_h3]:text-[var(--v2-ink)]',
  '[&_p]:text-[var(--v2-ink-soft)] [&_p+p]:mt-3.5',
  '[&_strong]:font-semibold [&_strong]:text-[var(--v2-ink)]',
  '[&_em]:italic [&_em]:text-[var(--v2-ink)]',
  '[&_ul]:mt-3.5 [&_ul]:space-y-2.5 [&_ul]:ps-5 [&_ul]:list-disc [&_ul]:marker:text-[var(--v2-ink-faint)]',
  '[&_li]:ps-1 [&_li]:text-[var(--v2-ink-soft)]',
  '[&_a]:font-medium [&_a]:text-[var(--v2-badge-warm-accent)] [&_a]:underline [&_a]:decoration-[color-mix(in_oklab,var(--v2-badge-warm-accent)_40%,transparent)] [&_a]:underline-offset-4 [&_a]:transition-colors hover:[&_a]:decoration-[var(--v2-badge-warm-accent)]',
  '[&_code]:rounded-[6px] [&_code]:bg-[var(--v2-tile)] [&_code]:px-1.5 [&_code]:py-0.5 [&_code]:font-mono [&_code]:text-[0.875em] [&_code]:text-[var(--v2-ink)]'
].join(' ')

export function V2LegalTemplate({
  policyId,
  badge,
  title,
  lastUpdated,
  intro,
  sections,
  contactEmail = 'support@memrynote.com'
}: V2LegalTemplateProps) {
  const [mobileTocOpen, setMobileTocOpen] = useState(false)
  const otherPolicies = LEGAL_POLICIES.filter((p) => p.id !== policyId)

  return (
    <V2PageShell>
      {/* Hero */}
      <section className="relative flex w-full flex-col items-center overflow-hidden px-5 pt-16 pb-14 text-center sm:px-8 sm:pt-22 sm:pb-18 lg:px-12 lg:pt-24 lg:pb-20">
        <div
          aria-hidden="true"
          className="v2-hero-grid-top pointer-events-none absolute start-1/2 top-0 h-[24rem] w-screen -translate-x-1/2 rtl:translate-x-1/2"
        />
        <div
          aria-hidden="true"
          style={{ backgroundImage: 'var(--v2-hero-glow-top)' }}
          className="pointer-events-none absolute start-1/2 top-[-14rem] h-[32rem] w-[54rem] -translate-x-1/2 rtl:translate-x-1/2"
        />

        <div className="relative z-10 mb-5">
          <V2EyebrowBadge tone="warm">{badge}</V2EyebrowBadge>
        </div>

        <h1 className="relative z-10 flex max-w-[52rem] flex-col items-center text-[clamp(2.25rem,4.6vw,4rem)] font-medium leading-[1.06] tracking-[-0.04em] text-balance">
          <span className="text-[var(--v2-ink)]">{title}.</span>
          <span className="v2-two block">Updated {lastUpdated}.</span>
        </h1>

        <p className="relative z-10 mt-5 max-w-[34rem] text-[16px] leading-[1.6] text-[var(--v2-ink-soft)] sm:text-[18px]">
          {intro}
        </p>

        {/* Policy switcher pills */}
        <nav
          aria-label="Legal policies"
          className="relative z-10 mt-7 flex flex-wrap items-center justify-center gap-2"
        >
          {LEGAL_POLICIES.map((policy) => {
            const isActive = policy.id === policyId
            return (
              <Link
                key={policy.id}
                to={policy.to}
                aria-current={isActive ? 'page' : undefined}
                className={`inline-flex h-8.5 items-center rounded-full px-3.5 text-[13.5px] font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--v2-green)] focus-visible:ring-offset-2 ${
                  isActive
                    ? 'bg-[var(--v2-ink)] text-[var(--v2-ground)]'
                    : 'bg-[var(--v2-tile)] text-[var(--v2-ink-soft)] hover:text-[var(--v2-ink)]'
                }`}
              >
                {policy.label}
              </Link>
            )
          })}
        </nav>
      </section>

      {/* Mobile Contents collapsible */}
      <div className="border-t border-[var(--v2-rule)] px-5 py-5 sm:px-8 lg:hidden">
        <div className="rounded-[16px] bg-[var(--v2-tile)] p-4">
          <button
            type="button"
            aria-expanded={mobileTocOpen}
            onClick={() => setMobileTocOpen((v) => !v)}
            className="flex w-full cursor-pointer items-center justify-between text-start focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--v2-green)]"
          >
            <span className="text-[12px] font-semibold uppercase tracking-[0.08em] text-[var(--v2-ink-soft)]">
              Contents ({sections.length})
            </span>
            <ChevronDown
              className={`size-4 text-[var(--v2-ink-soft)] transition-transform ${
                mobileTocOpen ? 'rotate-180' : ''
              }`}
              aria-hidden="true"
            />
          </button>
          {mobileTocOpen && (
            <ol className="mt-3 flex flex-col gap-1 border-s border-[var(--v2-rule)]">
              {sections.map((section) => (
                <li key={section.id}>
                  <a
                    href={`#${section.id}`}
                    onClick={() => setMobileTocOpen(false)}
                    className="flex items-baseline gap-2.5 py-1.5 ps-3 text-[14px] leading-5 text-[var(--v2-ink-soft)] transition-colors hover:text-[var(--v2-ink)]"
                  >
                    {section.number && (
                      <span className="w-5 shrink-0 font-mono text-[12px] text-[var(--v2-ink-faint)]">
                        {section.number}
                      </span>
                    )}
                    <span>{section.title}</span>
                  </a>
                </li>
              ))}
            </ol>
          )}
        </div>
      </div>

      {/* Main two-column legal chapter */}
      <RailChapter bodyClassName="px-5 sm:px-8 lg:px-12 py-12 sm:py-16 lg:py-20">
        <div className="grid w-full max-w-[1030px] grid-cols-1 gap-10 lg:grid-cols-[240px_minmax(0,680px)] lg:gap-16">
          {/* Desktop sticky sidebar */}
          <aside className="hidden lg:flex lg:flex-col lg:gap-6 lg:sticky lg:top-20 lg:self-start">
            <nav aria-label="On this page" className="flex flex-col gap-2.5">
              <p className="text-[12px] font-semibold uppercase tracking-[0.08em] text-[var(--v2-ink-faint)]">
                Contents
              </p>
              <ol className="flex flex-col border-s border-[var(--v2-rule)]">
                {sections.map((section, idx) => (
                  <li key={section.id}>
                    <a
                      href={`#${section.id}`}
                      className={`flex items-baseline gap-2.5 py-1.5 ps-3.5 text-[14px] leading-5 transition-colors hover:text-[var(--v2-ink)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--v2-green)] ${
                        idx === 0
                          ? '-ms-px border-s-2 border-[var(--v2-accent)] ps-3 font-medium text-[var(--v2-ink)]'
                          : 'text-[var(--v2-ink-soft)]'
                      }`}
                    >
                      {section.number && (
                        <span className="w-5 shrink-0 text-[13px] text-[var(--v2-ink-faint)]">
                          {section.number}
                        </span>
                      )}
                      <span>{section.title}</span>
                    </a>
                  </li>
                ))}
              </ol>
            </nav>

            <div className="flex flex-col gap-3 rounded-[16px] bg-[var(--v2-tile)] p-4.5">
              <p className="text-[15px] font-semibold leading-5 text-[var(--v2-ink)]">
                Other policies
              </p>
              <div className="flex flex-col gap-2">
                {otherPolicies.map((policy) => (
                  <Link
                    key={policy.id}
                    to={policy.to}
                    className="flex items-center justify-between gap-2 text-[14px] leading-5 transition-opacity hover:opacity-80 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--v2-green)]"
                  >
                    <span className="font-medium text-[var(--v2-badge-warm-accent)]">
                      {policy.label}
                    </span>
                    <span className="text-[12px] text-[var(--v2-ink-faint)]">{policy.updated}</span>
                  </Link>
                ))}
              </div>
              <p className="border-t border-[var(--v2-rule)] pt-2.5 text-[13px] leading-5 text-[var(--v2-ink-soft)]">
                Questions? Email{' '}
                <a
                  href={`mailto:${contactEmail}`}
                  className="font-medium text-[var(--v2-badge-warm-accent)] hover:underline"
                >
                  {contactEmail}
                </a>
                .
              </p>
            </div>
          </aside>

          {/* Legal body */}
          <article className={LEGAL_BODY_CLASS}>
            {sections.map((section) => (
              <section key={section.id} id={section.id} className="scroll-mt-24">
                <h2 className="mb-3.5 text-[22px] font-semibold leading-[1.28] tracking-[-0.025em] text-[var(--v2-ink)] sm:text-[24px]">
                  {section.number ? `${section.number}. ${section.title}` : section.title}
                </h2>
                <div>{section.content}</div>
              </section>
            ))}

            {/* Mobile other policies footer card */}
            <div className="mt-4 flex flex-col gap-3 rounded-[16px] bg-[var(--v2-tile)] p-5 lg:hidden">
              <p className="text-[15px] font-semibold text-[var(--v2-ink)]">Other policies</p>
              <div className="flex flex-col gap-2">
                {otherPolicies.map((policy) => (
                  <Link
                    key={policy.id}
                    to={policy.to}
                    className="flex items-center justify-between gap-2 text-[14px]"
                  >
                    <span className="font-medium text-[var(--v2-badge-warm-accent)]">
                      {policy.label}
                    </span>
                    <span className="text-[12px] text-[var(--v2-ink-faint)]">{policy.updated}</span>
                  </Link>
                ))}
              </div>
              <p className="border-t border-[var(--v2-rule)] pt-2.5 text-[13.5px] text-[var(--v2-ink-soft)]">
                Questions? Email{' '}
                <a href={`mailto:${contactEmail}`} className="font-medium">
                  {contactEmail}
                </a>
                .
              </p>
            </div>
          </article>
        </div>
      </RailChapter>
    </V2PageShell>
  )
}
