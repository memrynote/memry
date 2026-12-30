import { useState, type ReactNode } from 'react'
import { Link } from 'react-router'
import { trackLandingEvent } from '@/lib/analytics'
import { ChapterHeading, RailChapter } from '@/v2/components/V2Primitives'
import {
  ABOUT_AUDIENCES,
  ABOUT_COMMUNITY_LINKS,
  ABOUT_COMPETITOR_COUNT,
  ABOUT_DIFFERENTIATORS,
  ABOUT_EMAIL_CHANNELS,
  ABOUT_FAQS,
  ABOUT_FOUNDER_PILLS,
  ABOUT_HOW_STEPS,
  ABOUT_MILESTONES,
  ABOUT_SERVICES,
  FOUNDER_GITHUB_URL,
  TWITTER_DEV_URL,
  type AboutServiceIconId,
  type AboutTone
} from './about-data'

const TONE_ICON_STYLES: Record<AboutTone, string> = {
  sky: 'bg-[var(--v2-badge-sky-bg)] text-[var(--v2-badge-sky-fg)]',
  sage: 'bg-[var(--v2-badge-sage-bg)] text-[var(--v2-badge-sage-fg)]',
  peach: 'bg-[var(--v2-badge-peach-bg)] text-[var(--v2-badge-peach-fg)]',
  lilac: 'bg-[var(--v2-badge-lilac-bg)] text-[var(--v2-badge-lilac-fg)]',
  rose: 'bg-[var(--v2-badge-rose-bg)] text-[var(--v2-badge-rose-fg)]',
  mint: 'bg-[var(--v2-badge-mint-bg)] text-[var(--v2-badge-mint-fg)]'
}

function ServiceIcon({ id }: { id: AboutServiceIconId }) {
  switch (id) {
    case 'notes':
      return (
        <svg
          width="19"
          height="19"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.8"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <path d="M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9z" />
          <path d="M14 3v6h6M8 13h8M8 17h5" />
        </svg>
      )
    case 'tasks':
      return (
        <svg
          width="19"
          height="19"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.8"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <rect x="3" y="4" width="18" height="17" rx="3" />
          <path d="M8 12.5l2.5 2.5L16 9.5" />
        </svg>
      )
    case 'journal':
      return (
        <svg
          width="19"
          height="19"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.8"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <path d="M5 4h11a3 3 0 0 1 3 3v13H8a3 3 0 0 1-3-3z" />
          <path d="M9 8h6M9 12h6" />
        </svg>
      )
    case 'inbox':
      return (
        <svg
          width="19"
          height="19"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.8"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <path d="M3 13l3-8h12l3 8v6a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1z" />
          <path d="M3 13h5l1 2h6l1-2h5" />
        </svg>
      )
    case 'calendar':
      return (
        <svg
          width="19"
          height="19"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.8"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <rect x="3" y="5" width="18" height="16" rx="3" />
          <path d="M3 10h18M8 3v4M16 3v4" />
        </svg>
      )
    case 'sync':
      return (
        <svg
          width="19"
          height="19"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.8"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <rect x="4" y="11" width="16" height="10" rx="2" />
          <path d="M8 11V7a4 4 0 0 1 8 0v4" />
        </svg>
      )
    case 'cli':
      return (
        <svg
          width="19"
          height="19"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.8"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <rect x="3" y="4" width="18" height="16" rx="3" />
          <path d="M7 9l3 3-3 3M12 15h5" />
        </svg>
      )
    case 'clipper':
    default:
      return (
        <svg
          width="19"
          height="19"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.8"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <circle cx="12" cy="12" r="9" />
          <path d="M3 12h18M12 3a14 14 0 0 1 0 18M12 3a14 14 0 0 0 0 18" />
        </svg>
      )
  }
}

export function AboutTeamSection() {
  return (
    <RailChapter id="the-team-behind-memrynote">
      <ChapterHeading line1="One developer." line2="Working in the open." />

      <div className="grid w-full grid-cols-1 gap-4.5 lg:grid-cols-2">
        {/* Founder card */}
        <div className="flex flex-col justify-between gap-7 rounded-[28px] bg-[var(--v2-tile)] p-6 sm:p-7">
          <h3 className="text-[19px] font-medium leading-[1.35] tracking-[-0.015em] text-[var(--v2-ink)] sm:text-[21px]">
            Kaan Karaca, founder and developer.{' '}
            <span className="text-[var(--v2-ink-soft)]">
              He designs, builds and supports memrynote end to end, from the encryption layer to the
              pricing page.
            </span>
          </h3>

          <div className="flex flex-col gap-3 rounded-[16px] bg-[var(--v2-sheet)] px-5 pb-2 pt-4.5 shadow-[var(--v2-obj-shadow)]">
            <div className="flex items-center gap-3">
              <img
                src="/founder-h4yfans.jpg"
                alt="Kaan Karaca, founder of memrynote"
                width={44}
                height={44}
                loading="lazy"
                decoding="async"
                className="size-11 shrink-0 rounded-full object-cover ring-1 ring-[var(--v2-rule-strong)]"
              />
              <div className="flex flex-col gap-0.5 text-start">
                <span className="v2-font-ui text-[15px] font-semibold leading-5 text-[var(--v2-ink)]">
                  Kaan Karaca
                </span>
                <span className="v2-font-ui text-[12px] leading-4 text-[var(--v2-ink-soft)]">
                  Founder and developer
                </span>
              </div>
            </div>

            <div className="flex flex-wrap gap-1.5">
              {ABOUT_FOUNDER_PILLS.map((pill) => (
                <span
                  key={pill}
                  className="v2-font-ui inline-flex h-6 items-center rounded-[7px] bg-[var(--v2-tile)] px-2.5 text-[11px] leading-3.5 text-[var(--v2-ink-soft)]"
                >
                  {pill}
                </span>
              ))}
            </div>

            <div className="flex flex-col divide-y divide-[var(--v2-rule)]">
              <a
                href={TWITTER_DEV_URL}
                target="_blank"
                rel="noopener noreferrer"
                onClick={() => trackLandingEvent('landing_external_click', 'about:founder-x')}
                className="v2-font-ui flex items-center gap-2.5 py-2.75 text-[13px] text-[var(--v2-ink)] transition-colors hover:text-[var(--v2-accent)] focus-visible:rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--v2-green)]"
              >
                <svg
                  width="14"
                  height="14"
                  viewBox="0 0 24 24"
                  aria-hidden="true"
                  className="shrink-0"
                >
                  <path
                    d="M18.9 2H22l-7.6 8.7L23 22h-6.8l-5.3-6.9L4.8 22H1.7l8.1-9.3L1 2h7l4.8 6.3zM17.7 20h1.7L7.4 3.9H5.6z"
                    fill="currentColor"
                  />
                </svg>
                <span>@h4yfans on X</span>
              </a>
              <a
                href={FOUNDER_GITHUB_URL}
                target="_blank"
                rel="noopener noreferrer"
                onClick={() => trackLandingEvent('landing_external_click', 'about:founder-github')}
                className="v2-font-ui flex items-center gap-2.5 py-2.75 text-[13px] text-[var(--v2-ink)] transition-colors hover:text-[var(--v2-accent)] focus-visible:rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--v2-green)]"
              >
                <svg
                  width="14"
                  height="14"
                  viewBox="0 0 24 24"
                  aria-hidden="true"
                  className="shrink-0"
                >
                  <path
                    d="M12 2a10 10 0 0 0-3.2 19.5c.5.1.7-.2.7-.5v-1.7c-2.8.6-3.4-1.3-3.4-1.3-.5-1.2-1.1-1.5-1.1-1.5-.9-.6.1-.6.1-.6 1 .1 1.5 1 1.5 1 .9 1.6 2.4 1.1 3 .9.1-.7.4-1.1.6-1.4-2.2-.3-4.6-1.1-4.6-5 0-1.1.4-2 1-2.7-.1-.3-.4-1.3.1-2.7 0 0 .8-.3 2.8 1a9.6 9.6 0 0 1 5 0c1.9-1.3 2.8-1 2.8-1 .5 1.4.2 2.4.1 2.7.6.7 1 1.6 1 2.7 0 3.9-2.4 4.7-4.6 5 .4.3.7.9.7 1.9V21c0 .3.2.6.7.5A10 10 0 0 0 12 2z"
                    fill="currentColor"
                  />
                </svg>
                <span>h4yfans on GitHub</span>
              </a>
              <a
                href="mailto:hey@memrynote.com"
                className="v2-font-ui flex items-center gap-2.5 py-2.75 text-[13px] text-[var(--v2-ink)] transition-colors hover:text-[var(--v2-accent)] focus-visible:rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--v2-green)]"
              >
                <svg
                  width="14"
                  height="14"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.8"
                  aria-hidden="true"
                  className="shrink-0"
                >
                  <rect x="3" y="5" width="18" height="14" rx="2" />
                  <path d="M3 7l9 6 9-6" />
                </svg>
                <span>hey@memrynote.com</span>
              </a>
            </div>
          </div>
        </div>

        {/* Shipped in the open card */}
        <div className="flex flex-col justify-between gap-7 rounded-[28px] bg-[var(--v2-tile)] p-6 sm:p-7">
          <h3 className="text-[19px] font-medium leading-[1.35] tracking-[-0.015em] text-[var(--v2-ink)] sm:text-[21px]">
            Shipped in the open.{' '}
            <span className="text-[var(--v2-ink-soft)]">
              A public changelog and roadmap since the first commit. Revenue comes only from sync
              plans, never from ads or your data.
            </span>
          </h3>

          <div className="flex flex-col gap-1 rounded-[16px] bg-[var(--v2-sheet)] px-5 pb-4 pt-5 shadow-[var(--v2-obj-shadow)]">
            <ol className="flex flex-col">
              {ABOUT_MILESTONES.map((milestone, idx) => {
                const isLast = idx === ABOUT_MILESTONES.length - 1
                return (
                  <li key={milestone.date} className="flex gap-3.5">
                    <div className="flex w-3 shrink-0 flex-col items-center">
                      <span
                        aria-hidden="true"
                        className={`mt-0.5 size-2.5 shrink-0 rounded-full border-2 ${
                          milestone.current
                            ? 'border-[var(--v2-accent)] bg-[var(--v2-accent)]'
                            : 'border-[var(--v2-rule-strong)] bg-[var(--v2-sheet)]'
                        }`}
                      />
                      {!isLast && (
                        <span
                          aria-hidden="true"
                          className="h-7 w-0.5 shrink-0 bg-[var(--v2-rule)]"
                        />
                      )}
                    </div>
                    <div className="flex items-start gap-3 pb-3">
                      <span className="v2-font-mono w-16 shrink-0 text-[11px] leading-4 text-[var(--v2-ink-soft)]">
                        {milestone.date}
                      </span>
                      <span className="v2-font-ui text-[13px] font-medium leading-4 text-[var(--v2-ink)]">
                        {milestone.label}
                      </span>
                    </div>
                  </li>
                )
              })}
            </ol>

            <div className="mt-1 flex items-center justify-between border-t border-[var(--v2-rule)] pt-3">
              <span className="v2-font-ui text-[12px] text-[var(--v2-ink-soft)]">
                87 tagged releases
              </span>
              <Link
                to="/changelog"
                className="v2-font-ui text-[12px] font-medium text-[var(--v2-badge-warm-accent)] transition-opacity hover:underline focus-visible:rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--v2-green)]"
              >
                Changelog →
              </Link>
            </div>
          </div>
        </div>
      </div>
    </RailChapter>
  )
}

export function AboutWhatItDoesSection() {
  return (
    <RailChapter id="what-memrynote-does">
      <ChapterHeading line1="What memrynote does." line2="Eight parts, one vault." />

      <div className="grid w-full grid-cols-1 gap-3 sm:grid-cols-2 sm:gap-4 lg:grid-cols-4">
        {ABOUT_SERVICES.map((service) => (
          <Link
            key={service.id}
            to={service.href}
            className="group flex min-h-[196px] flex-col justify-between gap-6 rounded-[24px] bg-[var(--v2-tile)] p-6 text-start transition-[transform,box-shadow] duration-200 hover:-translate-y-0.5 hover:shadow-[var(--v2-obj-shadow)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--v2-green)] focus-visible:ring-offset-2 sm:min-h-[228px]"
          >
            <span
              className={`flex size-9.5 shrink-0 items-center justify-center rounded-[11px] ${TONE_ICON_STYLES[service.tone]}`}
            >
              <ServiceIcon id={service.id} />
            </span>

            <div className="flex flex-col gap-1.5">
              <h3 className="text-[18px] font-medium leading-6 text-[var(--v2-ink)] transition-colors group-hover:text-[var(--v2-accent)] sm:text-[19px]">
                {service.title}
              </h3>
              <p className="text-[14px] leading-[1.5] text-[var(--v2-ink-soft)]">{service.body}</p>
            </div>
          </Link>
        ))}
      </div>
    </RailChapter>
  )
}

export function AboutDifferentSection() {
  return (
    <RailChapter id="what-makes-memrynote-different">
      <ChapterHeading line1="How it’s different." line2="And who it’s for." />

      <div className="grid w-full grid-cols-1 gap-4.5 lg:grid-cols-[1.64fr_1fr]">
        <div className="flex flex-col rounded-[28px] bg-[var(--v2-tile)] px-6 pb-7 pt-5 sm:px-9">
          <div className="divide-y divide-[var(--v2-rule)]">
            {ABOUT_DIFFERENTIATORS.map((item) => (
              <div key={item.index} className="flex gap-4 py-5">
                <span className="v2-font-mono w-5.5 shrink-0 text-[11px] leading-6 text-[var(--v2-badge-warm-accent)]">
                  {item.index}
                </span>
                <div className="flex min-w-0 flex-1 flex-col gap-1">
                  <h3 className="text-[17px] font-medium leading-6 text-[var(--v2-ink)] sm:text-[18px]">
                    {item.title}
                  </h3>
                  <p className="text-[15px] leading-[1.55] text-[var(--v2-ink-soft)]">
                    {item.body}
                  </p>
                </div>
              </div>
            ))}
          </div>

          <p className="pt-3.5 text-[13px] leading-[1.5] text-[var(--v2-ink-soft)]">
            Competitor details as of mid-2026. Side-by-side breakdowns for {ABOUT_COMPETITOR_COUNT}{' '}
            apps are on the{' '}
            <Link
              to="/compare"
              className="font-medium text-[var(--v2-ink)] underline decoration-[var(--v2-rule-strong)] underline-offset-2 transition-colors hover:text-[var(--v2-accent)]"
            >
              compare page
            </Link>
            .
          </p>
        </div>

        <div
          id="who-uses-memrynote"
          className="flex flex-col gap-3.5 rounded-[28px] bg-[var(--v2-tile)] px-6 py-7 sm:px-7"
        >
          <h3 className="text-[21px] font-medium leading-7 text-[var(--v2-ink)]">Who uses it.</h3>
          <ul className="divide-y divide-[var(--v2-rule)]">
            {ABOUT_AUDIENCES.map((audience) => (
              <li key={audience} className="flex items-start gap-2.5 py-2.75">
                <span
                  aria-hidden="true"
                  className="mt-2 size-1.25 shrink-0 rounded-full bg-[var(--v2-badge-warm-accent)]"
                />
                <span className="text-[15px] leading-[1.48] text-[var(--v2-ink)]">{audience}</span>
              </li>
            ))}
          </ul>
        </div>
      </div>
    </RailChapter>
  )
}

export function AboutContactSection() {
  return (
    <RailChapter id="how-memrynote-works">
      <ChapterHeading line1="Easy to start." line2="A person to write to." />

      <div className="grid w-full grid-cols-1 gap-4.5 lg:grid-cols-2">
        {/* How it works */}
        <div className="flex flex-col justify-between gap-7 rounded-[28px] bg-[var(--v2-tile)] p-6 sm:p-7">
          <h3 className="text-[19px] font-medium leading-[1.35] tracking-[-0.015em] text-[var(--v2-ink)] sm:text-[21px]">
            How it works.{' '}
            <span className="text-[var(--v2-ink-soft)]">
              Local first, sync second, and nothing to set up before you write.
            </span>
          </h3>

          <ol className="divide-y divide-[var(--v2-rule)] overflow-hidden rounded-[16px] bg-[var(--v2-sheet)] shadow-[var(--v2-obj-shadow)]">
            {ABOUT_HOW_STEPS.map((step) => (
              <li key={step.step} className="flex gap-3.5 px-4.5 py-4">
                <span className="v2-font-ui flex size-6 shrink-0 items-center justify-center rounded-full bg-[var(--v2-badge-peach-bg)] text-[11px] font-semibold text-[var(--v2-badge-peach-fg)]">
                  {step.step}
                </span>
                <div className="flex min-w-0 flex-1 flex-col gap-0.5 text-start">
                  {step.href ? (
                    <Link
                      to={step.href}
                      className="v2-font-ui text-[13.5px] font-semibold leading-[1.35] text-[var(--v2-ink)] transition-colors hover:text-[var(--v2-accent)] focus-visible:rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--v2-green)]"
                    >
                      {step.title}
                    </Link>
                  ) : (
                    <span className="v2-font-ui text-[13.5px] font-semibold leading-[1.35] text-[var(--v2-ink)]">
                      {step.title}
                    </span>
                  )}
                  <p className="v2-font-ui text-[12.5px] leading-[1.45] text-[var(--v2-ink-soft)]">
                    {step.body}
                  </p>
                </div>
              </li>
            ))}
          </ol>
        </div>

        {/* Contact */}
        <div className="flex flex-col justify-between gap-7 rounded-[28px] bg-[var(--v2-tile)] p-6 sm:p-7">
          <h3 className="text-[19px] font-medium leading-[1.35] tracking-[-0.015em] text-[var(--v2-ink)] sm:text-[21px]">
            Kaan reads every email.{' '}
            <span className="text-[var(--v2-ink-soft)]">
              Pro includes priority support from him, and Believer adds a direct line.
            </span>
          </h3>

          <div className="flex flex-col gap-3">
            <div className="divide-y divide-[var(--v2-rule)] overflow-hidden rounded-[16px] bg-[var(--v2-sheet)] shadow-[var(--v2-obj-shadow)]">
              {ABOUT_EMAIL_CHANNELS.map((channel) => (
                <a
                  key={channel.email}
                  href={`mailto:${channel.email}`}
                  className="flex flex-wrap items-center justify-between gap-2 px-4.5 py-3 transition-colors hover:bg-[var(--v2-surface-subtle)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--v2-green)]"
                >
                  <span className="flex flex-col gap-0.5 text-start">
                    <span className="v2-font-ui text-[13px] font-semibold leading-[1.35] text-[var(--v2-ink)]">
                      {channel.email}
                    </span>
                    <span className="v2-font-ui text-[11.5px] leading-4 text-[var(--v2-ink-soft)]">
                      {channel.label}
                    </span>
                  </span>
                  {channel.sla ? (
                    <span className="v2-font-ui inline-flex h-5.5 shrink-0 items-center rounded-[6px] bg-[var(--v2-tile)] px-2 text-[11px] text-[var(--v2-ink-soft)]">
                      {channel.sla}
                    </span>
                  ) : null}
                </a>
              ))}
            </div>

            <div className="flex flex-wrap gap-1.5">
              {ABOUT_COMMUNITY_LINKS.map((item) => (
                <a
                  key={item.label}
                  href={item.href}
                  target="_blank"
                  rel="noopener noreferrer"
                  onClick={() =>
                    trackLandingEvent('landing_external_click', `about:${item.target}`)
                  }
                  className="v2-font-ui inline-flex h-7 items-center rounded-[8px] border border-[var(--v2-rule)] bg-[var(--v2-sheet)] px-2.5 text-[12px] text-[var(--v2-ink)] transition-colors hover:border-[var(--v2-rule-strong)] hover:text-[var(--v2-accent)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--v2-green)]"
                >
                  {item.label}
                </a>
              ))}
            </div>
          </div>
        </div>
      </div>
    </RailChapter>
  )
}

const KEY_FACT_ROWS: readonly { readonly term: string; readonly detail: ReactNode }[] = [
  { term: 'Company', detail: 'memrynote, an independent, founder-run software company' },
  { term: 'Founded', detail: '2025. First code written in December 2025' },
  {
    term: 'Founder',
    detail: (
      <>
        Kaan Karaca (
        <a
          href={TWITTER_DEV_URL}
          target="_blank"
          rel="noopener noreferrer"
          className="underline decoration-[var(--v2-rule-strong)] underline-offset-2 hover:text-[var(--v2-accent)]"
        >
          @h4yfans on X
        </a>{' '}
        and{' '}
        <a
          href={FOUNDER_GITHUB_URL}
          target="_blank"
          rel="noopener noreferrer"
          className="underline decoration-[var(--v2-rule-strong)] underline-offset-2 hover:text-[var(--v2-accent)]"
        >
          GitHub
        </a>
        )
      </>
    )
  },
  { term: 'Headquarters', detail: 'Remote' },
  {
    term: 'Core offering',
    detail:
      'A local-first desktop app for notes, tasks, journal, inbox and calendar, stored as plain Markdown files, with optional end-to-end encrypted sync'
  },
  {
    term: 'Platforms',
    detail:
      'macOS, Windows and Linux. iPhone app in TestFlight beta. Web clipper for Chrome and Firefox. No Android app'
  },
  {
    term: 'Pricing',
    detail:
      'Free on your device. Plus $4/mo billed yearly ($48) or $5 monthly. Pro $8/mo billed yearly ($96) or $10 monthly. Believer $500 once'
  },
  {
    term: 'Terms',
    detail:
      'Monthly or yearly, no minimum term. 14-day refund on every paid plan. The local app never expires'
  },
  {
    term: 'Encryption',
    detail: 'XChaCha20-Poly1305, Ed25519 and Argon2id through libsodium. Keys stay on your devices'
  },
  { term: 'License', detail: 'Open source, AGPL-3.0' },
  {
    term: 'Releases',
    detail: (
      <>
        87 tagged releases as of November 2026, all in the{' '}
        <Link
          to="/changelog"
          className="underline decoration-[var(--v2-rule-strong)] underline-offset-2 hover:text-[var(--v2-accent)]"
        >
          public changelog
        </Link>
      </>
    )
  },
  {
    term: 'Customers',
    detail: 'Individuals. memrynote does not publish or sell who its users are'
  },
  {
    term: 'Competitors',
    detail: (
      <>
        Obsidian, Notion, Evernote, Logseq, Anytype, Bear, Apple Notes, Capacities, Joplin and{' '}
        <Link
          to="/compare"
          className="underline decoration-[var(--v2-rule-strong)] underline-offset-2 hover:text-[var(--v2-accent)]"
        >
          {Math.max(ABOUT_COMPETITOR_COUNT - 9, 10)} more on the compare page
        </Link>
      </>
    )
  }
]

export function AboutKeyFactsSection() {
  return (
    <RailChapter id="key-facts">
      <h2 className="v2-h2 pb-12 text-center text-[var(--v2-ink)] sm:pb-16">Key facts</h2>

      <dl className="w-full divide-y divide-[var(--v2-rule)] rounded-[28px] bg-[var(--v2-tile)] px-6 py-4 sm:px-10">
        {KEY_FACT_ROWS.map((fact) => (
          <div
            key={fact.term}
            className="grid grid-cols-1 gap-1 py-3.5 text-start sm:grid-cols-[200px_1fr] sm:gap-6"
          >
            <dt className="text-[14.5px] font-medium leading-[1.45] text-[var(--v2-ink)] sm:text-[15px]">
              {fact.term}
            </dt>
            <dd className="text-[14.5px] leading-[1.5] text-[var(--v2-ink-soft)] sm:text-[15px]">
              {fact.detail}
            </dd>
          </div>
        ))}
      </dl>
    </RailChapter>
  )
}

export function AboutFaqSection() {
  const [openIndex, setOpenIndex] = useState<number | null>(0)

  return (
    <RailChapter id="frequently-asked-questions">
      <h2 className="v2-h2 pb-12 text-center text-[var(--v2-ink)] sm:pb-16">Questions</h2>

      <div className="flex w-full max-w-[680px] flex-col border-t border-[var(--v2-rule)]">
        {ABOUT_FAQS.map((item, idx) => {
          const isOpen = openIndex === idx
          const panelId = `about-faq-panel-${idx}`

          return (
            <div key={item.question} className="border-b border-[var(--v2-rule)]">
              <button
                type="button"
                aria-expanded={isOpen}
                aria-controls={panelId}
                onClick={() => setOpenIndex(isOpen ? null : idx)}
                className="flex w-full cursor-pointer items-center justify-between gap-4 py-5 text-start focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--v2-green)] focus-visible:ring-offset-2"
              >
                <span className="text-[16.5px] font-medium leading-6 text-[var(--v2-ink)] sm:text-[17px]">
                  {item.question}
                </span>
                <svg
                  width="16"
                  height="16"
                  viewBox="0 0 24 24"
                  aria-hidden="true"
                  className={`shrink-0 transition-colors ${
                    isOpen ? 'text-[var(--v2-ink)]' : 'text-[var(--v2-ink-faint)]'
                  }`}
                >
                  {isOpen ? (
                    <path
                      d="M5 12h14"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="1.6"
                      strokeLinecap="round"
                    />
                  ) : (
                    <path
                      d="M12 5v14M5 12h14"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="1.6"
                      strokeLinecap="round"
                    />
                  )}
                </svg>
              </button>
              <div
                id={panelId}
                hidden={!isOpen}
                className="-mt-1 max-w-[620px] pb-5 text-[15px] leading-[1.6] text-[var(--v2-ink-soft)]"
              >
                {item.answer}
              </div>
            </div>
          )
        })}
      </div>
    </RailChapter>
  )
}
