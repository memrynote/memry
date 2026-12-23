import { ArrowRight, ArrowUpRight, Mail, Quote } from 'lucide-react'
import { Link } from 'react-router'
import { BrandGlyph } from '@/components/layout/SocialLinks'
import { testimonials } from '../data/testimonials'
import { RailChapter } from './V2Primitives'

export function V2Testimonials({ preview = false }: { preview?: boolean }) {
  const entries = preview ? testimonials.slice(0, 4) : testimonials

  return (
    <RailChapter id="v2-testimonials" bodyClassName="px-5 py-16 sm:px-6 sm:py-24">
      {preview ? (
        <h2 className="sr-only">What people say about MemryNote</h2>
      ) : (
        <h1 className="v2-h2 mb-12 text-center text-balance text-[var(--v2-ink)]">
          MemryNote, <span className="text-[var(--v2-ink-soft)]">in their words.</span>
        </h1>
      )}
      <div className="grid w-full gap-4 md:grid-cols-2">
        {entries.map(({ id, source, quote }, index) => {
          const isLastPreview = preview && index === entries.length - 1
          const isDesktopBottomRowOnly = preview && index === 2 && !isLastPreview
          const maskClass = isLastPreview
            ? 'pb-12 [mask-image:linear-gradient(black_58%,transparent)] hover:[mask-image:none] focus-within:[mask-image:none] sm:pb-14'
            : isDesktopBottomRowOnly
              ? 'md:pb-14 md:[mask-image:linear-gradient(black_55%,transparent)] md:hover:[mask-image:none] md:focus-within:[mask-image:none]'
              : ''

          return (
            <figure
              key={id}
              className={`relative flex flex-col gap-4 rounded-[28px] bg-[var(--v2-tile)] p-6 sm:p-8 ${maskClass}`}
            >
              <figcaption className="flex items-center gap-3 text-[15px] leading-5 font-medium text-[var(--v2-ink)]">
                {source.name === 'Email' ? (
                  <>
                    <span className="grid size-10 place-items-center rounded-full bg-[var(--v2-badge-sage-bg)] text-[var(--v2-badge-sage-fg)]">
                      <Mail size={19} aria-hidden />
                    </span>
                    Email
                  </>
                ) : (
                  <a
                    href={source.href}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="group flex w-full items-center gap-3 after:absolute after:inset-0 after:rounded-[28px] focus-visible:outline-none focus-visible:after:ring-2 focus-visible:after:ring-[var(--v2-ink)] focus-visible:after:ring-inset"
                  >
                    <span
                      className={`grid size-10 shrink-0 place-items-center rounded-full ${source.name === 'Reddit' ? 'bg-[var(--v2-badge-warm-bg)] text-[var(--v2-badge-warm-accent)]' : 'bg-[var(--v2-badge-lilac-bg)] text-[var(--v2-badge-lilac-fg)]'}`}
                    >
                      <BrandGlyph name={source.name} className="size-5" />
                    </span>
                    <span>
                      {source.author}
                      <span className="block text-sm font-normal text-[var(--v2-ink-faint)]">
                        {source.name}
                      </span>
                    </span>
                    <ArrowUpRight
                      size={17}
                      aria-hidden
                      className="ms-auto text-[var(--v2-ink-faint)] group-hover:text-[var(--v2-ink)]"
                    />
                  </a>
                )}
              </figcaption>
              <blockquote className="text-[15px] leading-[1.55] tracking-[-0.01em] text-[var(--v2-ink-soft)] sm:text-[16px] [&_em]:font-medium [&_em]:text-[var(--v2-word)] [&_em]:not-italic [&_strong]:font-medium [&_strong]:text-[var(--v2-ink)]">
                {quote}
              </blockquote>
            </figure>
          )
        })}
      </div>
      {preview && (
        <Link
          to="/testimonials"
          className="group relative mt-2 flex w-full flex-wrap items-center gap-5 rounded-[28px] border border-[var(--v2-rule)] bg-[var(--v2-surface)] p-6 transition-colors hover:border-[var(--v2-rule-strong)] focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-[var(--v2-ink)] sm:p-8"
        >
          <span className="grid size-12 place-items-center rounded-2xl bg-[var(--v2-badge-warm-bg)] text-[var(--v2-badge-warm-accent)]">
            <Quote aria-hidden size={24} />
          </span>
          <span className="flex min-w-[min(100%,260px)] flex-1 flex-col gap-1">
            <span className="text-xl font-medium tracking-tight text-[var(--v2-ink)]">
              Why people switched to MemryNote
            </span>
            <span className="text-base text-[var(--v2-ink-soft)]">
              How people bring their notes, tasks and calendar together.
            </span>
          </span>
          <span className="inline-flex items-center gap-2 font-medium text-[var(--v2-ink)]">
            Read all testimonials <ArrowRight size={17} aria-hidden className="rtl:rotate-180" />
          </span>
        </Link>
      )}
    </RailChapter>
  )
}
