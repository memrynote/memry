import { useState } from 'react'
import { Link } from 'react-router'
import { FileText } from 'lucide-react'
import { PageHead } from '@/components/shared/PageHead'
import { BLOG_POSTS, getAllCategories, type BlogPost } from '@/lib/blog'
import { getBlogIndexJsonLd } from '@/lib/seo'
import { trackLandingEvent } from '@/lib/analytics'
import { V2PageShell } from '@/v2/components/V2PageShell'
import { V2ArrowRightIcon, V2EyebrowBadge, V2PageHero } from '@/v2/components/V2InnerPrimitives'
import { RailChapter } from '@/v2/components/V2Primitives'

type BadgeTone = 'sage' | 'mint' | 'sky' | 'rose' | 'stone'

function getCategoryTone(category: string): BadgeTone {
  switch (category) {
    case 'Philosophy & Workflows':
      return 'sage'
    case 'Security & Cryptography':
      return 'mint'
    case 'Architecture & Engineering':
      return 'sky'
    case 'Guides & Migration':
      return 'rose'
    default:
      return 'stone'
  }
}

function formatShortDate(isoString: string): string {
  const date = new Date(isoString)
  return date.toLocaleDateString('en-US', {
    year: 'numeric',
    month: 'short',
    day: 'numeric'
  })
}

function getSortedPosts(posts: readonly BlogPost[]): readonly BlogPost[] {
  // oxlint-disable-next-line unicorn/no-array-sort -- landing tsconfig targets ES2022 without Array#toSorted
  return [...posts].sort(
    (a, b) => new Date(b.datePublished).getTime() - new Date(a.datePublished).getTime()
  )
}

function FeaturedJournalFileCard() {
  return (
    <div className="flex flex-col overflow-hidden rounded-[16px] bg-[var(--v2-sheet)] shadow-[var(--v2-obj-shadow)]">
      <div className="flex h-10 shrink-0 items-center gap-2 border-b border-[var(--v2-rule)] px-4">
        <FileText className="size-3.5 text-[var(--v2-ink-faint)]" aria-hidden="true" />
        <span className="v2-font-mono text-[12px] leading-4 text-[var(--v2-ink-soft)]">
          journal/2026-08-31.md
        </span>
      </div>
      <div className="v2-font-mono flex flex-col px-5 pt-4.5 pb-5.5 text-[12.5px] leading-[1.68]">
        <span className="text-[var(--v2-ink-faint)]">---</span>
        <span>
          <span className="text-[var(--v2-badge-warm-accent)]">title:</span>{' '}
          <span className="text-[var(--v2-ink)]">Monday, August 31, 2026</span>
        </span>
        <span>
          <span className="text-[var(--v2-badge-warm-accent)]">date:</span>{' '}
          <span className="text-[var(--v2-ink)]">2026-08-31</span>
        </span>
        <span>
          <span className="text-[var(--v2-badge-warm-accent)]">tags:</span>{' '}
          <span className="text-[var(--v2-ink)]">[reflection, deep-work]</span>
        </span>
        <span>
          <span className="text-[var(--v2-badge-warm-accent)]">mood:</span>{' '}
          <span className="text-[var(--v2-ink)]">focused</span>
        </span>
        <span className="text-[var(--v2-ink-faint)]">---</span>
        <span className="mt-2.5 text-[var(--v2-ink)]"># Morning intentions</span>
        <span className="text-[var(--v2-ink-soft)]">
          Focus on uninterrupted writing before noon.
        </span>
        <span className="mt-2.5 text-[var(--v2-ink)]">## Evening reflections</span>
        <span className="text-[var(--v2-ink-soft)]">
          Walks between writing blocks make a measurable difference.
        </span>
      </div>
    </div>
  )
}

export function BlogIndexPage() {
  const [selectedCategory, setSelectedCategory] = useState<string | null>(null)
  const categories = getAllCategories()
  const sortedPosts = getSortedPosts(BLOG_POSTS)

  const filteredPosts = selectedCategory
    ? sortedPosts.filter((post) => post.category === selectedCategory)
    : sortedPosts

  const featuredPost = BLOG_POSTS.find((post) => post.featured) ?? BLOG_POSTS[0]
  const jsonLd = getBlogIndexJsonLd(BLOG_POSTS)

  return (
    <>
      <PageHead page="blog" pageJsonLd={jsonLd} />
      <V2PageShell>
        <V2PageHero
          compact
          badge={<V2EyebrowBadge tone="stone">The memrynote blog</V2EyebrowBadge>}
          line1="Notes on privacy"
          line2="and plain text."
          subtitle="Essays, architecture breakdowns and practical guides on local-first systems, cryptography, and owning your memories."
        />

        {/* Ch · Featured */}
        {featuredPost && (
          <RailChapter bodyClassName="px-5 sm:px-8 lg:px-12 py-12 sm:py-16 lg:py-18">
            <div className="grid w-full max-w-[1080px] grid-cols-1 items-center gap-8 rounded-[28px] bg-[var(--v2-tile)] p-6 sm:p-8 lg:grid-cols-[minmax(0,1fr)_448px] lg:gap-12 lg:p-10">
              <div className="flex flex-col">
                <p className="text-[12px] font-semibold uppercase tracking-[0.08em] text-[var(--v2-ink-faint)]">
                  Featured Guide
                </p>

                <div className="mt-4 flex flex-wrap items-center gap-2.5">
                  <span
                    className="v2-feature-badge rounded-full px-2.5 py-0.5 text-[12px]"
                    data-badge-tone={getCategoryTone(featuredPost.category)}
                  >
                    {featuredPost.category}
                  </span>
                  <span className="text-[13.5px] leading-4.5 text-[var(--v2-ink-soft)]">
                    <time dateTime={featuredPost.datePublished}>
                      {formatShortDate(featuredPost.datePublished)}
                    </time>{' '}
                    · {featuredPost.readingTime}
                  </span>
                </div>

                <h2 className="mt-4 text-[28px] font-semibold leading-[1.15] tracking-[-0.03em] text-[var(--v2-ink)] sm:text-[36px]">
                  <Link
                    to={`/blog/${featuredPost.slug}`}
                    onClick={() =>
                      trackLandingEvent('landing_nav_click', `blog:featured:${featuredPost.slug}`)
                    }
                    className="transition-colors hover:text-[var(--v2-badge-warm-accent)] focus-visible:rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--v2-green)]"
                  >
                    {featuredPost.title}
                  </Link>
                </h2>

                <p className="mt-3.5 text-[16px] leading-[1.6] text-[var(--v2-ink-soft)] sm:text-[17px]">
                  {featuredPost.summary}
                </p>

                <div className="mt-7 flex flex-wrap items-center justify-between gap-4">
                  <div className="flex items-center gap-3">
                    <span
                      aria-hidden="true"
                      className="flex size-9.5 shrink-0 items-center justify-center rounded-full bg-[var(--v2-badge-peach-bg)] text-[13.5px] font-semibold text-[var(--v2-badge-peach-fg)]"
                    >
                      KK
                    </span>
                    <div className="flex flex-col">
                      <span className="text-[14.5px] font-medium leading-4.5 text-[var(--v2-ink)]">
                        {featuredPost.author.name}
                      </span>
                      <span className="text-[13px] leading-4 text-[var(--v2-ink-soft)]">
                        {featuredPost.author.role}
                      </span>
                    </div>
                  </div>

                  <Link
                    to={`/blog/${featuredPost.slug}`}
                    onClick={() =>
                      trackLandingEvent(
                        'landing_nav_click',
                        `blog:featured-btn:${featuredPost.slug}`
                      )
                    }
                    className="v2-btn v2-btn-primary h-11 rounded-[11px] px-4.5 text-[15px]"
                  >
                    <span>Read article</span>
                    <V2ArrowRightIcon />
                  </Link>
                </div>
              </div>

              <FeaturedJournalFileCard />
            </div>
          </RailChapter>
        )}

        {/* Ch · All posts */}
        <RailChapter bodyClassName="px-5 sm:px-8 lg:px-12 py-14 sm:py-20">
          <div className="flex w-full max-w-[1030px] flex-col gap-7">
            <div className="flex flex-col gap-2 sm:flex-row sm:items-baseline sm:justify-between sm:gap-4">
              <h2 className="text-[clamp(1.75rem,3.4vw,2.5rem)] font-semibold leading-[1.1] tracking-[-0.04em] text-[var(--v2-ink)]">
                Every post, <span className="v2-two">newest first.</span>
              </h2>
              <p className="text-[14.5px] leading-5.5 text-[var(--v2-ink-soft)] sm:text-end">
                Showing {filteredPosts.length} {filteredPosts.length === 1 ? 'article' : 'articles'}
              </p>
            </div>

            {/* Category filter chips (horizontal scroll on mobile) */}
            <fieldset className="m-0 border-0 p-0">
              <legend className="sr-only">Filter posts by category</legend>
              <div className="-mx-5 flex gap-1.5 overflow-x-auto px-5 pb-1 sm:mx-0 sm:flex-wrap sm:overflow-visible sm:px-0 sm:pb-0">
                <button
                  type="button"
                  aria-pressed={selectedCategory === null}
                  onClick={() => setSelectedCategory(null)}
                  className={`inline-flex h-8.5 shrink-0 cursor-pointer items-center rounded-full px-3.5 text-[13.5px] font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--v2-green)] ${
                    selectedCategory === null
                      ? 'bg-[var(--v2-ink)] text-[var(--v2-ground)]'
                      : 'bg-[var(--v2-tile)] text-[var(--v2-ink-soft)] hover:text-[var(--v2-ink)]'
                  }`}
                >
                  All
                </button>
                {categories.map((cat) => {
                  const isActive = selectedCategory === cat
                  return (
                    <button
                      key={cat}
                      type="button"
                      aria-pressed={isActive}
                      onClick={() => setSelectedCategory(cat)}
                      className={`inline-flex h-8.5 shrink-0 cursor-pointer items-center rounded-full px-3.5 text-[13.5px] font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--v2-green)] ${
                        isActive
                          ? 'bg-[var(--v2-ink)] text-[var(--v2-ground)]'
                          : 'bg-[var(--v2-tile)] text-[var(--v2-ink-soft)] hover:text-[var(--v2-ink)]'
                      }`}
                    >
                      {cat}
                    </button>
                  )
                })}
              </div>
            </fieldset>

            {/* Post list */}
            <div className="flex flex-col border-b border-[var(--v2-rule)]">
              {filteredPosts.map((post) => (
                <article
                  key={post.slug}
                  className="group border-t border-[var(--v2-rule)] py-6 sm:py-6.5"
                >
                  <Link
                    to={`/blog/${post.slug}`}
                    onClick={() => trackLandingEvent('landing_nav_click', `blog:card:${post.slug}`)}
                    className="grid grid-cols-1 items-start gap-3 focus-visible:rounded-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--v2-green)] md:grid-cols-[150px_minmax(0,1fr)_220px] md:gap-8"
                  >
                    {/* Date + read time */}
                    <div className="flex items-center justify-between gap-3 md:flex-col md:items-start md:gap-1 md:pt-0.5">
                      <div className="flex items-center gap-2 md:flex-col md:items-start md:gap-1">
                        <time
                          dateTime={post.datePublished}
                          className="text-[14.5px] font-semibold leading-5 text-[var(--v2-ink)]"
                        >
                          {formatShortDate(post.datePublished)}
                        </time>
                        <span className="text-[13px] leading-4.5 text-[var(--v2-ink-soft)]">
                          {post.readingTime}
                        </span>
                      </div>
                      <span
                        className="v2-feature-badge rounded-full px-2.5 md:hidden"
                        data-badge-tone={getCategoryTone(post.category)}
                      >
                        {post.category}
                      </span>
                    </div>

                    {/* Title + description */}
                    <div className="flex flex-col gap-1.5">
                      <h3 className="text-[19px] font-medium leading-[1.3] tracking-[-0.015em] text-[var(--v2-ink)] transition-colors group-hover:text-[var(--v2-badge-warm-accent)] sm:text-[21px]">
                        {post.title}
                      </h3>
                      <p className="text-[14.5px] leading-[1.58] text-[var(--v2-ink-soft)] sm:text-[15px]">
                        {post.description}
                      </p>
                    </div>

                    {/* Desktop category + arrow */}
                    <div className="hidden items-center justify-end gap-3.5 pt-0.5 md:flex">
                      <span
                        className="v2-feature-badge rounded-full px-2.5"
                        data-badge-tone={getCategoryTone(post.category)}
                      >
                        {post.category}
                      </span>
                      <V2ArrowRightIcon className="size-4 text-[var(--v2-ink-faint)] transition-transform duration-200 group-hover:translate-x-0.5 group-hover:text-[var(--v2-ink)]" />
                    </div>
                  </Link>
                </article>
              ))}
            </div>
          </div>
        </RailChapter>

        {/* Ch · Ask */}
        <div className="flex w-full justify-center px-5 pb-16 sm:px-8 sm:pb-24 lg:px-12">
          <div className="flex w-full max-w-[1080px] flex-col items-start justify-between gap-5 rounded-[24px] bg-[var(--v2-tile)] px-6 py-7 sm:flex-row sm:items-center sm:px-8">
            <div className="flex flex-col gap-1">
              <h2 className="text-[20px] font-semibold leading-7 tracking-[-0.02em] text-[var(--v2-ink)] sm:text-[22px]">
                Your notes belong to you.
              </h2>
              <p className="text-[15px] leading-5.5 text-[var(--v2-ink-soft)]">
                memrynote is open source and free on your device. No account, no time limit.
              </p>
            </div>
            <div className="flex flex-wrap gap-2.5">
              <Link
                to="/security"
                className="v2-btn v2-btn-ghost h-11 rounded-[11px] px-4.5 text-[15px]"
              >
                How encryption works
              </Link>
              <Link
                to="/download"
                className="v2-btn v2-btn-primary h-11 rounded-[11px] px-4.5 text-[15px]"
              >
                Download memrynote
              </Link>
            </div>
          </div>
        </div>
      </V2PageShell>
    </>
  )
}
