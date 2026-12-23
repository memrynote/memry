import { Link, useParams } from 'react-router'
import { Calendar, ChevronLeft, Clock } from 'lucide-react'
import { PageHead } from '@/components/shared/PageHead'
import { getPostBySlug, getRelatedPosts, type BlogPost } from '@/lib/blog'
import { V2PageShell } from '@/v2/components/V2PageShell'
import { V2ArrowRightIcon } from '@/v2/components/V2InnerPrimitives'
import { RailChapter } from '@/v2/components/V2Primitives'
import { buildBlogToc, getBlogCategoryTone } from '@/v2/pages/blog/blog-utils'
import {
  BlogAuthorBio,
  BlogFaqView,
  BlogSectionView,
  DesktopBlogToc,
  KeyTakeawaysBox,
  MobileBlogToc,
  MobileRelatedFeatureCard,
  ShortAnswerTable
} from '@/v2/pages/blog/V2BlogPostParts'
import { NotFound } from './NotFound'

function formatLongDate(isoString: string): string {
  const date = new Date(isoString)
  return date.toLocaleDateString('en-US', {
    year: 'numeric',
    month: 'long',
    day: 'numeric'
  })
}

export function BlogPostView({ post }: { readonly post: BlogPost }) {
  const relatedPosts = getRelatedPosts(post.slug, 2)
  const tocEntries = buildBlogToc(post)
  const categoryTone = getBlogCategoryTone(post.category)
  const dateLabel =
    post.dateModified === post.datePublished ? (
      <time dateTime={post.datePublished}>{formatLongDate(post.datePublished)}</time>
    ) : (
      <span>
        Updated <time dateTime={post.dateModified}>{formatLongDate(post.dateModified)}</time>
      </span>
    )

  return (
    <>
      <PageHead page={post.pageKey} article={post} />
      <V2PageShell>
        {/* Article header */}
        <header className="w-full px-5 pt-10 pb-10 sm:px-8 sm:pt-16 sm:pb-14 lg:px-12 lg:pt-20 lg:pb-16">
          <div className="mx-auto grid w-full max-w-[1030px] grid-cols-1 gap-6 lg:grid-cols-[240px_minmax(0,680px)] lg:gap-16">
            <div className="flex items-start lg:pt-1.5">
              <Link
                to="/blog"
                className="inline-flex items-center gap-1.5 text-[14.5px] font-medium text-[var(--v2-ink-soft)] transition-colors hover:text-[var(--v2-ink)] focus-visible:rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--v2-green)]"
              >
                <ChevronLeft className="size-4 shrink-0 rtl:rotate-180" aria-hidden="true" />
                <span>All posts</span>
              </Link>
            </div>

            <div className="flex flex-col">
              <div className="flex flex-wrap items-center gap-2 text-[14px]">
                <Link
                  to="/blog"
                  className="text-[var(--v2-ink-soft)] transition-colors hover:text-[var(--v2-ink)]"
                >
                  Blog
                </Link>
                <span aria-hidden="true" className="text-[var(--v2-ink-faint)]">
                  /
                </span>
                <span
                  className="v2-feature-badge rounded-full px-2.5 text-[12px]"
                  data-badge-tone={categoryTone}
                >
                  {post.category}
                </span>
              </div>

              <h1 className="mt-5 text-[clamp(2rem,4.4vw,3rem)] font-semibold leading-[1.12] tracking-[-0.035em] text-balance text-[var(--v2-ink)]">
                {post.title}
              </h1>

              <p className="mt-5 text-[18px] leading-[1.58] text-[var(--v2-ink-soft)] sm:text-[20px]">
                {post.lead}
              </p>

              {/* Author & date bar */}
              <div className="mt-8 flex flex-wrap items-center justify-between gap-4 border-t border-[var(--v2-rule)] pt-5">
                <div className="flex items-center gap-3">
                  <span
                    aria-hidden="true"
                    className="flex size-10 shrink-0 items-center justify-center rounded-full bg-[var(--v2-badge-peach-bg)] text-[14px] font-semibold text-[var(--v2-badge-peach-fg)]"
                  >
                    KK
                  </span>
                  <div className="flex flex-col gap-0.5">
                    <span className="text-[15px] font-medium leading-4.5 text-[var(--v2-ink)]">
                      {post.byline ?? post.author.name}
                    </span>
                    {!post.byline && (
                      <span className="text-[13px] leading-4 text-[var(--v2-ink-soft)]">
                        {post.author.role}
                      </span>
                    )}
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-4 text-[13.5px] text-[var(--v2-ink-soft)]">
                  <span className="inline-flex items-center gap-1.5">
                    <Calendar className="size-3.5 text-[var(--v2-ink-faint)]" aria-hidden="true" />
                    {dateLabel}
                  </span>
                  <span className="inline-flex items-center gap-1.5">
                    <Clock className="size-3.5 text-[var(--v2-ink-faint)]" aria-hidden="true" />
                    <span>{post.readingTime}</span>
                  </span>
                </div>
              </div>
            </div>
          </div>
        </header>

        {/* Mobile TOC */}
        <MobileBlogToc entries={tocEntries} />

        {/* Ch · Article */}
        <RailChapter bodyClassName="px-5 sm:px-8 lg:px-12 py-12 sm:py-16 lg:py-20">
          <div className="grid w-full max-w-[1030px] grid-cols-1 gap-10 lg:grid-cols-[240px_minmax(0,680px)] lg:gap-16">
            <DesktopBlogToc entries={tocEntries} post={post} />

            <article className="min-w-0">
              {post.shortAnswer && <ShortAnswerTable rows={post.shortAnswer} />}

              {post.sections.map((section) => (
                <BlogSectionView key={section.heading} section={section} />
              ))}

              {post.faqs && <BlogFaqView faqs={post.faqs} />}

              <KeyTakeawaysBox takeaways={post.takeaways} />

              <MobileRelatedFeatureCard post={post} />

              <BlogAuthorBio post={post} />
            </article>
          </div>
        </RailChapter>

        {/* Ch · Related */}
        {relatedPosts.length > 0 && (
          <RailChapter bodyClassName="px-5 sm:px-8 lg:px-12 py-16 sm:py-20 lg:py-24">
            <div className="flex w-full max-w-[1030px] flex-col gap-7">
              <div className="flex flex-col gap-2 sm:flex-row sm:items-baseline sm:justify-between sm:gap-4">
                <h2 className="text-[clamp(1.75rem,3.4vw,2.5rem)] font-semibold leading-[1.1] tracking-[-0.04em] text-[var(--v2-ink)]">
                  Keep reading, <span className="v2-two">related guides.</span>
                </h2>
                <Link
                  to="/blog"
                  className="text-[15px] font-medium text-[var(--v2-badge-warm-accent)] transition-opacity hover:opacity-80"
                >
                  All posts
                </Link>
              </div>

              <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                {relatedPosts.map((related) => (
                  <article
                    key={related.slug}
                    className="group flex flex-col justify-between gap-4 rounded-[24px] bg-[var(--v2-tile)] p-6 transition-transform duration-200 hover:-translate-y-0.5 sm:p-7"
                  >
                    <div className="flex flex-col gap-3">
                      <div className="flex flex-wrap items-center gap-2.5">
                        <span
                          className="v2-feature-badge rounded-full px-2.5 text-[12px]"
                          data-badge-tone={getBlogCategoryTone(related.category)}
                        >
                          {related.category}
                        </span>
                        <span className="text-[13px] text-[var(--v2-ink-soft)]">
                          {related.readingTime}
                        </span>
                      </div>

                      <h3 className="text-[20px] font-medium leading-[1.3] tracking-[-0.015em] text-[var(--v2-ink)] transition-colors group-hover:text-[var(--v2-badge-warm-accent)] sm:text-[22px]">
                        <Link to={`/blog/${related.slug}`}>{related.title}</Link>
                      </h3>

                      <p className="text-[14.5px] leading-[1.58] text-[var(--v2-ink-soft)] sm:text-[15px]">
                        {related.description}
                      </p>
                    </div>

                    <Link
                      to={`/blog/${related.slug}`}
                      className="inline-flex w-fit items-center gap-1.5 pt-1 text-[14.5px] font-medium text-[var(--v2-ink)] transition-colors group-hover:text-[var(--v2-badge-warm-accent)]"
                    >
                      <span>Read</span>
                      <V2ArrowRightIcon className="size-3.5" />
                    </Link>
                  </article>
                ))}
              </div>
            </div>
          </RailChapter>
        )}
      </V2PageShell>
    </>
  )
}

// Individual static page wrappers for server-side prerendering & client routing
export function JournalLongevityPostPage() {
  const post = getPostBySlug('how-to-keep-a-plain-text-daily-journal-that-outlives-any-app')
  if (!post) return <NotFound />
  return <BlogPostView post={post} />
}

export function E2EEncryptionPostPage() {
  const post = getPostBySlug('what-end-to-end-encrypted-notes-actually-means')
  if (!post) return <NotFound />
  return <BlogPostView post={post} />
}

export function LocalFirstOfflinePostPage() {
  const post = getPostBySlug('local-first-vs-cloud-first-note-taking-apps')
  if (!post) return <NotFound />
  return <BlogPostView post={post} />
}

export function TerminalPkmPostPage() {
  const post = getPostBySlug('running-a-pkm-from-the-terminal')
  if (!post) return <NotFound />
  return <BlogPostView post={post} />
}

export function MarkdownMigrationPostPage() {
  const post = getPostBySlug('migrating-from-evernote-notion-to-markdown')
  if (!post) return <NotFound />
  return <BlogPostView post={post} />
}

export function BestE2EENotesPostPage() {
  const post = getPostBySlug('best-end-to-end-encrypted-notes-apps')
  if (!post) return <NotFound />
  return <BlogPostView post={post} />
}

export function PrivateNotionAlternativesPostPage() {
  const post = getPostBySlug('private-notion-alternatives-that-work-offline')
  if (!post) return <NotFound />
  return <BlogPostView post={post} />
}

export function PrivateJournalingAppsPostPage() {
  const post = getPostBySlug('most-private-journaling-apps')
  if (!post) return <NotFound />
  return <BlogPostView post={post} />
}

export function BestJournalingAppsPostPage() {
  const post = getPostBySlug('best-journaling-apps')
  if (!post) return <NotFound />
  return <BlogPostView post={post} />
}

export function OpenSourceNoteAppsPostPage() {
  const post = getPostBySlug('open-source-note-taking-apps')
  if (!post) return <NotFound />
  return <BlogPostView post={post} />
}

// Generalized dynamic client route fallback
export function DynamicBlogPostPage() {
  const { slug } = useParams<{ slug: string }>()
  if (!slug) return <NotFound />
  const post = getPostBySlug(slug)
  if (!post) return <NotFound />
  return <BlogPostView post={post} />
}
