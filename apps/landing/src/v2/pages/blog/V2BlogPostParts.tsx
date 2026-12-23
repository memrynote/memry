import { useState } from 'react'
import { Link } from 'react-router'
import { AlertTriangle, CheckCircle2, ChevronDown, Code2, Info, Lightbulb } from 'lucide-react'
import type { BlogCallout, BlogFaq, BlogPost, BlogSection, BlogShortAnswerRow } from '@/lib/blog'
import { trackLandingEvent } from '@/lib/analytics'
import { V2ArrowRightIcon } from '@/v2/components/V2InnerPrimitives'
import { getSectionSlug, type BlogTocEntry } from './blog-utils'

export function MobileBlogToc({ entries }: { readonly entries: readonly BlogTocEntry[] }) {
  const [open, setOpen] = useState(false)
  if (entries.length === 0) return null

  return (
    <div className="border-t border-[var(--v2-rule)] px-5 py-5 sm:px-8 lg:hidden">
      <div className="rounded-[16px] bg-[var(--v2-tile)] p-4.5">
        <button
          type="button"
          aria-expanded={open}
          onClick={() => setOpen((prev) => !prev)}
          className="flex w-full cursor-pointer items-center justify-between gap-2 text-start focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--v2-green)]"
        >
          <span className="text-[12px] font-semibold uppercase tracking-[0.08em] text-[var(--v2-ink-soft)]">
            On this page
          </span>
          <ChevronDown
            className={`size-4 text-[var(--v2-ink-soft)] transition-transform ${
              open ? 'rotate-180' : ''
            }`}
            aria-hidden="true"
          />
        </button>
        {open && (
          <nav aria-label="On this page" className="mt-3 border-s border-[var(--v2-rule)]">
            {entries.map((entry, idx) => (
              <a
                key={entry.id}
                href={`#${entry.id}`}
                onClick={() => setOpen(false)}
                className={`block py-1.5 ps-3.5 text-[14px] leading-5 transition-colors hover:text-[var(--v2-ink)] ${
                  idx === 0
                    ? '-ms-px border-s-2 border-[var(--v2-accent)] ps-3 font-medium text-[var(--v2-ink)]'
                    : 'text-[var(--v2-ink-soft)]'
                }`}
              >
                {entry.label}
              </a>
            ))}
          </nav>
        )}
      </div>
    </div>
  )
}

export function DesktopBlogToc({
  entries,
  post
}: {
  readonly entries: readonly BlogTocEntry[]
  readonly post: BlogPost
}) {
  return (
    <aside className="hidden lg:flex lg:flex-col lg:gap-5 lg:sticky lg:top-20 lg:self-start">
      {entries.length > 0 && (
        <nav aria-label="On this page" className="flex flex-col gap-2.5">
          <p className="text-[12px] font-semibold uppercase tracking-[0.08em] text-[var(--v2-ink-faint)]">
            On this page
          </p>
          <div className="flex flex-col border-s border-[var(--v2-rule)]">
            {entries.map((entry, idx) => (
              <a
                key={entry.id}
                href={`#${entry.id}`}
                className={`py-1.75 ps-3.5 text-[14px] leading-5 transition-colors hover:text-[var(--v2-ink)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--v2-green)] ${
                  idx === 0
                    ? '-ms-px border-s-2 border-[var(--v2-accent)] ps-3 font-medium text-[var(--v2-ink)]'
                    : 'text-[var(--v2-ink-soft)]'
                }`}
              >
                {entry.label}
              </a>
            ))}
          </div>
        </nav>
      )}

      <div className="flex flex-col gap-2.5 rounded-[16px] bg-[var(--v2-tile)] p-4.5">
        <p className="text-[15px] font-semibold leading-5 text-[var(--v2-ink)]">
          {post.relatedFeature.label}
        </p>
        <p className="text-[13.5px] leading-[1.52] text-[var(--v2-ink-soft)]">
          {post.relatedFeature.description}
        </p>
        <Link
          to={post.relatedFeature.href}
          onClick={() => trackLandingEvent('landing_nav_click', `blog:cta:${post.slug}`)}
          className="inline-flex w-fit items-center gap-1 text-[14px] font-medium text-[var(--v2-badge-warm-accent)] transition-opacity hover:opacity-80 focus-visible:rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--v2-green)]"
        >
          <span>Learn more</span>
          <V2ArrowRightIcon className="size-3.5" />
        </Link>
      </div>
    </aside>
  )
}

function CalloutBox({ callout }: { readonly callout: BlogCallout }) {
  const isWarning = callout.type === 'warning'
  const isTip = callout.type === 'tip'
  const Icon = isWarning ? AlertTriangle : isTip ? Lightbulb : Info
  const iconTone = isWarning
    ? 'text-[var(--v2-word-orange)]'
    : isTip
      ? 'text-[var(--v2-green)]'
      : 'text-[var(--v2-badge-warm-accent)]'

  return (
    <div className="my-7 flex items-start gap-3.5 rounded-[18px] bg-[var(--v2-tile)] px-5 py-5 sm:px-6 sm:py-5.5">
      <Icon className={`mt-0.5 size-5 shrink-0 ${iconTone}`} aria-hidden="true" />
      <div className="flex min-w-0 flex-1 flex-col gap-1.5">
        {callout.title && (
          <h4 className="text-[16px] font-semibold leading-5.5 text-[var(--v2-ink)] sm:text-[17px]">
            {callout.title}
          </h4>
        )}
        <p className="text-[15px] leading-[1.62] text-[var(--v2-ink-soft)] sm:text-[16px]">
          {callout.text}
        </p>
      </div>
    </div>
  )
}

function CodeBlockView({
  code,
  language,
  filename
}: {
  readonly code: string
  readonly language: string
  readonly filename?: string
}) {
  return (
    <div className="my-7 overflow-hidden rounded-[18px] border border-white/10 bg-[#141210] text-[#F5F0EA] shadow-[var(--v2-obj-shadow)]">
      {filename && (
        <div className="flex items-center justify-between border-b border-white/10 px-4 py-2.5">
          <span className="v2-font-mono flex items-center gap-2 text-[12px] text-[#A39E98]">
            <Code2 className="size-3.5 text-[#FF671A]" aria-hidden="true" />
            <span>{filename}</span>
          </span>
          <span className="v2-font-mono text-[10.5px] uppercase tracking-[0.08em] text-[#8A8279]">
            {language}
          </span>
        </div>
      )}
      <pre className="v2-font-mono overflow-x-auto p-4 text-[12.5px] leading-[1.68] text-[#F5F0EA] sm:p-5 sm:text-[13px]">
        <code>{code}</code>
      </pre>
    </div>
  )
}

function ComparisonTableView({ table }: { readonly table: NonNullable<BlogSection['table']> }) {
  return (
    <div className="my-7 overflow-x-auto rounded-[18px] border border-[var(--v2-rule)] bg-[var(--v2-sheet)]">
      <table className="w-full text-start text-[14px] sm:text-[15px]">
        <thead>
          <tr className="border-b border-[var(--v2-rule)] bg-[var(--v2-tile)]">
            {table.headers.map((header) => (
              <th
                key={header}
                scope="col"
                className="px-4 py-3.5 text-start font-semibold text-[var(--v2-ink)]"
              >
                {header}
              </th>
            ))}
          </tr>
        </thead>
        <tbody className="divide-y divide-[var(--v2-rule)]">
          {table.rows.map((row) => (
            <tr key={row[0]} className="transition-colors hover:bg-[var(--v2-surface-subtle)]">
              {row.map((cell, idx) => (
                <td
                  key={table.headers[idx]}
                  className={`px-4 py-3.5 leading-[1.55] ${
                    idx === 0
                      ? 'font-medium text-[var(--v2-ink)]'
                      : idx === row.length - 1
                        ? 'font-medium text-[var(--v2-badge-warm-accent)]'
                        : 'text-[var(--v2-ink-soft)]'
                  }`}
                >
                  {cell}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

export function ShortAnswerTable({ rows }: { readonly rows: readonly BlogShortAnswerRow[] }) {
  return (
    <section
      id="short-answer"
      aria-labelledby="short-answer-heading"
      className="mb-12 scroll-mt-24"
    >
      <h2
        id="short-answer-heading"
        className="mb-4 text-[24px] font-semibold leading-[1.2] tracking-[-0.03em] text-[var(--v2-ink)] sm:text-[28px]"
      >
        The short answer
      </h2>
      <div className="overflow-x-auto rounded-[18px] border border-[var(--v2-rule)] bg-[var(--v2-sheet)]">
        <table className="w-full text-start text-[14.5px] sm:text-[15px]">
          <thead>
            <tr className="border-b border-[var(--v2-rule)] bg-[var(--v2-tile)]">
              <th scope="col" className="px-4 py-3.5 text-start font-semibold text-[var(--v2-ink)]">
                If you…
              </th>
              <th scope="col" className="px-4 py-3.5 text-start font-semibold text-[var(--v2-ink)]">
                Pick
              </th>
            </tr>
          </thead>
          <tbody className="divide-y divide-[var(--v2-rule)]">
            {rows.map((row) => (
              <tr key={row.anchor}>
                <td className="px-4 py-3.5 leading-[1.55] text-[var(--v2-ink-soft)]">
                  {row.situation}
                </td>
                <td className="px-4 py-3.5 font-medium">
                  <a
                    href={`#${row.anchor}`}
                    className="rounded-sm text-[var(--v2-badge-warm-accent)] hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--v2-green)]"
                  >
                    {row.pick}
                  </a>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  )
}

export function BlogSectionView({ section }: { readonly section: BlogSection }) {
  const sectionId = getSectionSlug(section)

  return (
    <section id={sectionId} className="mt-12 first:mt-0 scroll-mt-24">
      <h2 className="mb-4.5 text-[24px] font-semibold leading-[1.2] tracking-[-0.03em] text-[var(--v2-ink)] sm:text-[30px]">
        {section.heading}
      </h2>

      {section.paragraphs.map((p) => (
        <p
          key={p}
          className="mb-5 text-[16.5px] leading-[1.72] text-[var(--v2-ink-soft)] sm:text-[18px]"
        >
          {p}
        </p>
      ))}

      {section.facts && (
        <dl className="my-6 divide-y divide-[var(--v2-rule)] rounded-[18px] border border-[var(--v2-rule)] bg-[var(--v2-sheet)]">
          {section.facts.map((fact) => (
            <div
              key={fact.label}
              className="grid gap-1 px-4.5 py-3.5 sm:grid-cols-[11rem_1fr] sm:gap-4"
            >
              <dt className="text-[14px] font-semibold text-[var(--v2-ink)]">{fact.label}</dt>
              <dd className="text-[14.5px] leading-[1.6] text-[var(--v2-ink-soft)] sm:text-[15.5px]">
                {fact.value}
              </dd>
            </div>
          ))}
        </dl>
      )}

      {section.bullets && (
        <ul className="my-6 space-y-3">
          {section.bullets.map((b) => (
            <li
              key={b}
              className="flex items-start gap-3 text-[16px] leading-[1.68] text-[var(--v2-ink-soft)] sm:text-[17px]"
            >
              <span
                aria-hidden="true"
                className="mt-2.5 size-1.5 shrink-0 rounded-full bg-[var(--v2-accent)]"
              />
              <span>{b}</span>
            </li>
          ))}
        </ul>
      )}

      {section.callout && <CalloutBox callout={section.callout} />}
      {section.code && (
        <CodeBlockView
          code={section.code.code}
          language={section.code.language}
          filename={section.code.filename}
        />
      )}
      {section.table && <ComparisonTableView table={section.table} />}

      {section.links && (
        <ul className="my-6 space-y-3">
          {section.links.map((link) => (
            <li key={link.href}>
              <Link
                to={link.href}
                className="group block rounded-[18px] border border-[var(--v2-rule)] bg-[var(--v2-sheet)] px-5 py-4 transition-colors hover:border-[var(--v2-rule-strong)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--v2-green)]"
              >
                <span className="inline-flex items-center gap-1.5 text-[16.5px] font-semibold text-[var(--v2-ink)] transition-colors group-hover:text-[var(--v2-badge-warm-accent)]">
                  <span>{link.label}</span>
                  <V2ArrowRightIcon className="size-4" />
                </span>
                <span className="mt-1 block text-[14.5px] leading-[1.55] text-[var(--v2-ink-soft)]">
                  {link.description}
                </span>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}

export function BlogFaqView({ faqs }: { readonly faqs: readonly BlogFaq[] }) {
  return (
    <section id="faq" className="mt-14 scroll-mt-24">
      <h2 className="mb-5 text-[24px] font-semibold leading-[1.2] tracking-[-0.03em] text-[var(--v2-ink)] sm:text-[30px]">
        Frequently asked questions
      </h2>
      <div className="divide-y divide-[var(--v2-rule)] border-y border-[var(--v2-rule)]">
        {faqs.map((faq) => (
          <div key={faq.question} className="py-5">
            <h3 className="mb-2 text-[17px] font-semibold leading-[1.4] text-[var(--v2-ink)]">
              {faq.question}
            </h3>
            <p className="text-[15.5px] leading-[1.68] text-[var(--v2-ink-soft)] sm:text-[16.5px]">
              {faq.answer}
            </p>
          </div>
        ))}
      </div>
    </section>
  )
}

export function KeyTakeawaysBox({ takeaways }: { readonly takeaways: readonly string[] }) {
  if (takeaways.length === 0) return null
  return (
    <section
      id="key-takeaways"
      className="my-12 scroll-mt-24 rounded-[24px] bg-[var(--v2-tile)] p-6 sm:p-7.5"
    >
      <div className="mb-4 flex items-center gap-2.5">
        <CheckCircle2 className="size-5 shrink-0 text-[var(--v2-green)]" aria-hidden="true" />
        <h2 className="text-[20px] font-semibold leading-6 tracking-[-0.02em] text-[var(--v2-ink)]">
          Key takeaways
        </h2>
      </div>
      <ul className="space-y-3">
        {takeaways.map((item) => (
          <li
            key={item}
            className="flex items-start gap-2.5 text-[15px] leading-[1.6] text-[var(--v2-ink-soft)] sm:text-[15.5px]"
          >
            <svg
              width="16"
              height="16"
              viewBox="0 0 24 24"
              aria-hidden="true"
              className="mt-1 shrink-0 text-[var(--v2-green)]"
            >
              <path
                d="m5 12 5 5 9-10"
                fill="none"
                stroke="currentColor"
                strokeWidth="2.4"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </svg>
            <span>{item}</span>
          </li>
        ))}
      </ul>
    </section>
  )
}

export function MobileRelatedFeatureCard({ post }: { readonly post: BlogPost }) {
  return (
    <div className="my-8 flex flex-col gap-2.5 rounded-[22px] bg-[var(--v2-tile)] p-6 lg:hidden">
      <p className="text-[11.5px] font-semibold uppercase tracking-[0.08em] text-[var(--v2-badge-warm-accent)]">
        In memrynote
      </p>
      <h3 className="text-[20px] font-semibold leading-6.5 text-[var(--v2-ink)]">
        {post.relatedFeature.label}
      </h3>
      <p className="text-[14.5px] leading-[1.58] text-[var(--v2-ink-soft)]">
        {post.relatedFeature.description}
      </p>
      <div className="pt-2">
        <Link
          to={post.relatedFeature.href}
          onClick={() => trackLandingEvent('landing_nav_click', `blog:cta:${post.slug}`)}
          className="v2-btn v2-btn-primary h-10 rounded-[10px] px-4 text-[14px]"
        >
          <span>Learn more</span>
          <V2ArrowRightIcon />
        </Link>
      </div>
    </div>
  )
}

export function BlogAuthorBio({ post }: { readonly post: BlogPost }) {
  return (
    <div className="mt-12 flex items-start gap-4 border-t border-[var(--v2-rule)] pt-8">
      <span
        aria-hidden="true"
        className="flex size-11 shrink-0 items-center justify-center rounded-full bg-[var(--v2-badge-peach-bg)] text-[14.5px] font-semibold text-[var(--v2-badge-peach-fg)]"
      >
        KK
      </span>
      <div className="flex flex-col gap-1">
        <h3 className="text-[15.5px] font-semibold text-[var(--v2-ink)]">
          Written by {post.author.name}
        </h3>
        <p className="text-[14.5px] leading-[1.6] text-[var(--v2-ink-soft)]">
          Building memrynote — a local-first, zero-knowledge encrypted workspace for notes, tasks,
          and daily writing.
        </p>
        {post.author.url && (
          <a
            href={post.author.url}
            target="_blank"
            rel="noopener noreferrer"
            className="mt-1 inline-flex w-fit items-center gap-1 text-[13.5px] font-medium text-[var(--v2-badge-warm-accent)] hover:underline"
          >
            Follow on X
          </a>
        )}
      </div>
    </div>
  )
}
