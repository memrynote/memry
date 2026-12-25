import { useState } from 'react'
import { Link } from 'react-router'
import { SocialLinks } from '@/components/layout/SocialLinks'
import { AskAi } from '@/components/site/AskAi'
import { trackLandingEvent } from '@/lib/analytics'
import { DOCS_URL, REDDIT_URL, TWITTER_DEV_URL } from '@/lib/constants'
import { V2FooterNodeEasterEgg } from './V2FooterNodeEasterEgg'
import { MemryMark } from './V2Primitives'

type FooterLinkItem =
  | { readonly label: string; readonly to: string; readonly external?: false }
  | { readonly label: string; readonly href: string; readonly external: true }

type FooterColumn = {
  readonly heading: string
  readonly links: readonly FooterLinkItem[]
}

const FOOTER_COLUMNS: readonly FooterColumn[] = [
  {
    heading: 'Product',
    links: [
      { label: 'All features', to: '/features' },
      { label: 'Inbox', to: '/features/inbox' },
      { label: 'Notes', to: '/features/notes' },
      { label: 'Plan', to: '/features/tasks' },
      { label: 'Journal', to: '/features/journal' },
      { label: 'Agent', to: '/features/ai-agent' }
    ]
  },
  {
    heading: 'Get it',
    links: [
      { label: 'Download', to: '/download' },
      { label: 'Pricing', to: '/pricing' },
      { label: 'Changelog', to: '/changelog' },
      { label: 'Docs', href: DOCS_URL, external: true }
    ]
  },
  {
    heading: 'Founder',
    links: [
      { label: 'Kaan on X', href: TWITTER_DEV_URL, external: true },
      { label: 'Feedback', href: REDDIT_URL, external: true }
    ]
  },
  {
    heading: 'Legal',
    links: [
      { label: 'Terms', to: '/terms' },
      { label: 'Privacy', to: '/privacy' }
    ]
  }
]

const HEADING_CLASS =
  'text-[13px] font-semibold leading-4 tracking-[0.02em] text-[#6F6A65] lg:pb-1 lg:text-[18px] lg:font-medium lg:leading-6 lg:tracking-[-0.02em] lg:text-[#F5F0EA]'

const LINK_CLASS =
  'text-[15px] leading-5 text-[#A39E98] transition-colors hover:text-[#F5F0EA] focus-visible:rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--v2-green)] lg:leading-[18px] lg:text-[#CFC7BD]'

export function V2Footer() {
  const [currentYear] = useState(() => new Date().getFullYear())

  return (
    <footer className="relative flex w-full flex-col overflow-hidden border-t border-[var(--v2-rule)] bg-[#141210]">
      <div
        aria-hidden="true"
        className="v2-footer-dots pointer-events-none absolute inset-0 z-[2]"
      />

      {/* Top content container: brand + AskAi, 5 columns, and copyright divider */}
      <div className="relative z-10 mx-auto w-full max-w-[1176px] px-5 pt-16 sm:px-6 lg:pt-20">
        <div className="flex w-full flex-col gap-10 lg:flex-row lg:justify-between lg:gap-8">
          <div className="flex flex-col lg:w-[260px] lg:shrink-0">
            <Link
              to="/v2"
              className="group inline-flex w-fit items-center gap-2 rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--v2-green)]"
              onClick={() => trackLandingEvent('landing_nav_click', 'footer:logo')}
            >
              <MemryMark width={20} height={16} />
              <span className="text-[17px] font-semibold leading-[22px] text-[#F5F0EA] transition-colors group-hover:text-[#FF671A]">
                memrynote
              </span>
            </Link>
            <p className="mt-2.5 max-w-[300px] text-[15px] leading-[22px] text-[#8A8279] lg:max-w-none lg:text-[14px] lg:leading-5">
              Notes, tasks, journal and calendar. On your device, encrypted when it syncs.
            </p>
            <div className="mt-6">
              <AskAi variant="plain" />
            </div>
          </div>

          <div className="grid grid-cols-2 gap-x-7 gap-y-9 lg:flex lg:flex-1 lg:justify-between lg:gap-6">
            {FOOTER_COLUMNS.map((col) => (
              <div key={col.heading} className="flex flex-col gap-3 lg:w-[132px] lg:shrink-0">
                <h3 className={HEADING_CLASS}>{col.heading}</h3>
                {col.links.map((item) =>
                  item.external ? (
                    <a
                      key={item.label}
                      href={item.href}
                      target="_blank"
                      rel="noopener noreferrer"
                      className={LINK_CLASS}
                    >
                      {item.label}
                    </a>
                  ) : (
                    <Link key={item.label} to={item.to} className={LINK_CLASS}>
                      {item.label}
                    </Link>
                  )
                )}
              </div>
            ))}

            <div className="col-span-2 flex flex-col gap-3.5 lg:col-span-1 lg:w-[168px] lg:shrink-0">
              <h3 className={HEADING_CLASS}>Connect</h3>
              <SocialLinks variant="v2" />
            </div>
          </div>
        </div>

        <div className="mt-14 flex flex-col items-start justify-between gap-3 border-t border-white/10 pt-7 sm:flex-row sm:items-center">
          <p className="text-[13px] text-[#8A8279]">
            © {currentYear} memrynote. All rights reserved.
          </p>
          <p className="text-[13px] text-[#8A8279]">
            An indie project by{' '}
            <a
              href={TWITTER_DEV_URL}
              target="_blank"
              rel="noopener noreferrer"
              className="text-[#FF671A] hover:underline focus-visible:rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--v2-green)]"
              onClick={() => trackLandingEvent('landing_external_click', 'footer:founder-twitter')}
            >
              @h4yfans
            </a>
          </p>
        </div>
      </div>

      {/* Bottom faded wordmark (z-[1], beneath footer dots at z-[2]) + overscroll node constellation (z-[3]) */}
      <V2FooterNodeEasterEgg />
    </footer>
  )
}
