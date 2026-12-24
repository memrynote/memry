import { Link } from 'react-router'
import { Helmet } from 'react-helmet-async'
import { V2PageShell } from '@/v2/components/V2PageShell'
import { V2ArrowRightIcon, V2EyebrowBadge, V2PageHero } from '@/v2/components/V2InnerPrimitives'
import { RailChapter } from '@/v2/components/V2Primitives'

const FALLBACK_LINKS = [
  {
    title: 'Download',
    description: 'macOS, Windows and Linux. Free, with no account.',
    to: '/download'
  },
  {
    title: 'Pricing',
    description: 'Free on your device. Paid plans add encrypted sync.',
    to: '/pricing'
  },
  {
    title: 'Blog',
    description: 'Essays and guides on privacy and plain text.',
    to: '/blog'
  },
  {
    title: 'FAQ',
    description: "What's free, what works offline, where files live.",
    to: '/faq'
  }
] as const

function HomeGlyph() {
  return (
    <svg
      width="15"
      height="15"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.9"
      strokeLinejoin="round"
      aria-hidden="true"
      className="shrink-0"
    >
      <path d="M4 11l8-7 8 7v8.5a1.5 1.5 0 0 1-1.5 1.5H15v-6H9v6H5.5A1.5 1.5 0 0 1 4 19.5z" />
    </svg>
  )
}

export function NotFound() {
  return (
    <V2PageShell contentId="not-found-content">
      <Helmet>
        <title>Page not found — memrynote</title>
        <meta name="robots" content="noindex" />
      </Helmet>

      <V2PageHero
        badge={
          <V2EyebrowBadge tone="warm" className="v2-font-mono">
            404
          </V2EyebrowBadge>
        }
        line1="Page not found."
        line2="Your notes are fine."
        subtitle="The page you're looking for doesn't exist or has been moved."
        actions={
          <Link to="/" className="v2-btn v2-btn-primary h-12 rounded-[12px] px-5 text-[15.5px]">
            <HomeGlyph />
            <span>Back to home</span>
          </Link>
        }
      />

      <RailChapter bodyClassName="px-5 sm:px-6 py-16 sm:py-20 lg:py-24">
        <div className="flex w-full max-w-[1080px] flex-col gap-6 sm:gap-7">
          <p className="text-start text-[15px] leading-[1.45] text-[var(--v2-ink-soft)]">
            Or try one of these.
          </p>

          <div className="grid w-full grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
            {FALLBACK_LINKS.map((item) => (
              <Link
                key={item.to}
                to={item.to}
                className="group flex flex-col justify-between gap-2 rounded-[22px] bg-[var(--v2-tile)] px-6 py-5.5 text-start transition-[transform,box-shadow] duration-200 hover:-translate-y-0.5 hover:shadow-[var(--v2-obj-shadow)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--v2-green)] focus-visible:ring-offset-2"
              >
                <div className="flex items-center justify-between gap-3">
                  <h2 className="text-[19px] font-semibold leading-6 tracking-[-0.015em] text-[var(--v2-ink)]">
                    {item.title}
                  </h2>
                  <V2ArrowRightIcon className="size-[15px] text-[var(--v2-ink-faint)] transition-transform duration-200 group-hover:translate-x-0.5 group-hover:text-[var(--v2-ink)]" />
                </div>
                <p className="text-[15px] leading-[1.48] text-[var(--v2-ink-soft)]">
                  {item.description}
                </p>
              </Link>
            ))}
          </div>
        </div>
      </RailChapter>
    </V2PageShell>
  )
}
