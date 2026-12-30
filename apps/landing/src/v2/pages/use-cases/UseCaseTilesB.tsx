import { Laptop, Link2, Lock, Smartphone } from 'lucide-react'
import { BentoTile } from '@/v2/components/V2Primitives'

const SLEEP_BARS: readonly { readonly day: number; readonly height: number }[] = [
  93, 72, 114, 126, 87, 54, 102, 117, 132, 96, 78, 90, 111, 123, 66, 57, 99, 108, 120, 102, 84, 93,
  117, 129, 105, 72, 90, 114, 123, 108
].map((height, day) => ({ day, height }))

export function WritersBento() {
  return (
    <div className="grid w-full grid-cols-1 gap-3.5 lg:grid-cols-[1fr_2fr]">
      <BentoTile
        title="See what connects."
        description="Backlinks and local graph links reveal threads across chapters and research notes."
      >
        <div className="v2-font-ui flex flex-col gap-2.5 rounded-[16px] bg-[var(--v2-sheet)] p-4 shadow-[var(--v2-obj-shadow)]">
          <div className="flex items-center justify-between border-b border-[var(--v2-rule)] pb-2">
            <span className="text-[11px] font-semibold uppercase tracking-[0.06em] text-[var(--v2-ink-faint)]">
              Backlinks · 4
            </span>
            <Link2 className="size-3.5 text-[var(--v2-badge-warm-accent)]" aria-hidden="true" />
          </div>
          {[
            {
              title: 'Chapter 03 · The Harbor',
              excerpt: '“...references the [[1924 ferry log]]...”'
            },
            { title: 'Character · Clara', excerpt: '“First appears in [[Chapter 03]] at dusk.”' },
            {
              title: 'Research · Tagus river',
              excerpt: '“Old timetable linked from [[Lisbon Notes]].”'
            }
          ].map((link) => (
            <div
              key={link.title}
              className="flex flex-col gap-0.5 rounded-[10px] bg-[var(--v2-surface-subtle)] p-2.5"
            >
              <span className="text-[12.5px] font-semibold text-[var(--v2-ink)]">{link.title}</span>
              <span className="text-[11.5px] leading-4 text-[var(--v2-ink-soft)]">
                {link.excerpt}
              </span>
            </div>
          ))}
        </div>
      </BentoTile>

      <BentoTile
        title="Think on a canvas."
        description="Every card is the real note, task or event from your vault. Move drafts in space, then keep writing."
      >
        <div className="v2-font-ui relative grid grid-cols-1 gap-3 rounded-[16px] bg-[var(--v2-sheet)] p-4.5 shadow-[var(--v2-obj-shadow)] sm:grid-cols-3">
          <div className="flex flex-col gap-2 rounded-[12px] border border-[var(--v2-rule)] bg-[var(--v2-surface-subtle)] p-3">
            <span className="v2-feature-badge w-fit" data-badge-tone="peach">
              Draft
            </span>
            <span className="text-[13px] font-semibold text-[var(--v2-ink)]">Opening scene</span>
            <p className="text-[11.5px] leading-4.5 text-[var(--v2-ink-soft)]">
              Fog on the river before the first ferry leaves Cacilhas.
            </p>
          </div>
          <div className="flex flex-col gap-2 rounded-[12px] border border-[var(--v2-badge-warm-border)] bg-[var(--v2-badge-warm-bg)] p-3">
            <span className="v2-feature-badge w-fit" data-badge-tone="sky">
              Character
            </span>
            <span className="text-[13px] font-semibold text-[var(--v2-ink)]">Clara’s notebook</span>
            <p className="text-[11.5px] leading-4.5 text-[var(--v2-ink-soft)]">
              Carries 3 postcards from 1988. Connects to Act II reveal.
            </p>
          </div>
          <div className="flex flex-col gap-2 rounded-[12px] border border-[var(--v2-rule)] bg-[var(--v2-surface-subtle)] p-3">
            <span className="v2-feature-badge w-fit" data-badge-tone="sage">
              Research
            </span>
            <span className="text-[13px] font-semibold text-[var(--v2-ink)]">
              Tram 28 route map
            </span>
            <p className="text-[11.5px] leading-4.5 text-[var(--v2-ink-soft)]">
              Saved as plain .excalidraw file in your vault folder.
            </p>
          </div>
        </div>
      </BentoTile>
    </div>
  )
}

export function FoundersBento() {
  return (
    <div className="grid w-full grid-cols-1 gap-3.5 lg:grid-cols-[2fr_1fr]">
      <BentoTile
        title="A page for every day."
        description="Your daily standup, key decisions, and tasks sit beside today’s schedule in one Markdown file."
      >
        <div className="grid grid-cols-1 gap-4 rounded-[16px] bg-[var(--v2-sheet)] p-5 shadow-[var(--v2-obj-shadow)] sm:grid-cols-[1.4fr_1fr]">
          <div className="flex flex-col gap-2.5">
            <span className="v2-font-mono text-[11px] text-[var(--v2-ink-faint)]">
              journal/2026-11-18.md
            </span>
            <span className="v2-font-heading text-[22px] font-semibold text-[var(--v2-ink)]">
              Wednesday, Nov 18
            </span>
            <p className="v2-font-ui text-[13px] leading-5.5 text-[var(--v2-ink-soft)]">
              Closed Q4 roadmap review with engineering. Decided to ship mobile sync first and keep
              local pricing free forever.
            </p>
            <p className="v2-font-ui text-[13px] leading-5.5 text-[var(--v2-ink-soft)]">
              Linked to <span className="font-medium text-[var(--v2-accent)]">[[Q4 Strategy]]</span>{' '}
              and <span className="font-medium text-[var(--v2-accent)]">[[Investor Update]]</span>.
            </p>
          </div>

          <div className="v2-font-ui flex flex-col gap-2.5 border-t border-[var(--v2-rule)] pt-3 sm:border-s sm:border-t-0 sm:ps-4 sm:pt-0">
            <span className="text-[11px] font-semibold uppercase tracking-[0.06em] text-[var(--v2-ink-faint)]">
              Day context
            </span>
            <div className="rounded-[9px] bg-[var(--v2-surface-subtle)] p-2.5 text-[12px]">
              <span className="block font-medium text-[var(--v2-ink)]">
                10:00 Weekly product sync
              </span>
              <span className="text-[11px] text-[var(--v2-ink-soft)]">Google Calendar</span>
            </div>
            <div className="rounded-[9px] bg-[var(--v2-surface-subtle)] p-2.5 text-[12px]">
              <span className="block font-medium text-[var(--v2-ink)]">
                Send November update draft
              </span>
              <span className="text-[11px] text-[var(--v2-badge-warm-accent)]">Due today</span>
            </div>
          </div>
        </div>
      </BentoTile>

      <BentoTile
        title="Encrypted before it leaves."
        description="The sync server stores ciphertext. It never sees a word you wrote."
      >
        <div className="flex flex-col gap-3">
          <div className="flex items-center justify-between gap-2">
            <span className="v2-font-ui inline-flex h-8.5 items-center gap-1.75 rounded-[9px] bg-[var(--v2-sheet)] px-2.75 text-[12px] font-semibold text-[var(--v2-ink)] shadow-[var(--v2-obj-shadow)]">
              <Laptop className="size-3.5 text-[var(--v2-badge-warm-accent)]" aria-hidden="true" />
              Your Mac
            </span>
            <span
              aria-hidden="true"
              className="h-px flex-1 border-t-[1.5px] border-dotted border-[var(--v2-rule-strong)]"
            />
            <span className="v2-font-ui inline-flex h-8.5 items-center gap-1.75 rounded-[9px] bg-[var(--v2-sheet)] px-2.75 text-[12px] font-semibold text-[var(--v2-ink)] shadow-[var(--v2-obj-shadow)]">
              <Smartphone
                className="size-3.5 text-[var(--v2-badge-warm-accent)]"
                aria-hidden="true"
              />
              iPhone
            </span>
          </div>

          <div className="flex flex-col gap-1.5 rounded-[12px] bg-[var(--v2-sheet)] p-3 shadow-[var(--v2-obj-shadow)]">
            <div className="flex items-center gap-1.5">
              <Lock className="size-3 text-[var(--v2-badge-sky-fg)]" aria-hidden="true" />
              <span className="v2-font-ui text-[11px] font-semibold text-[var(--v2-badge-sky-fg)]">
                What the server sees
              </span>
            </div>
            <span className="v2-font-mono break-all text-[11px] leading-4 text-[var(--v2-ink-soft)]">
              x9fK2·a71Qe0·Zt4mR8·vB3n·L0wq7Y·e2Hs9c·Gk1pD·8uTz·Wm5r0·N7qa
            </span>
          </div>

          <span className="v2-font-ui text-center text-[11px] text-[var(--v2-ink-faint)]">
            XChaCha20-Poly1305 · keys stay on your devices
          </span>
        </div>
      </BentoTile>
    </div>
  )
}

export function PersonalProductivityBento() {
  return (
    <div className="grid w-full grid-cols-1 gap-3.5 lg:grid-cols-[2fr_1fr]">
      <BentoTile
        title="Track anything."
        description="A Chart block plots any property you log: sleep, mood, pages read, kilometers walked."
      >
        <div className="v2-font-ui flex flex-col gap-3.5 rounded-[16px] bg-[var(--v2-sheet)] px-5 py-4.5 shadow-[var(--v2-obj-shadow)]">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <div className="flex flex-wrap items-baseline gap-2">
              <span className="text-[14px] font-semibold text-[var(--v2-ink)]">Sleep</span>
              <span className="text-[12px] text-[var(--v2-ink-faint)]">
                last 30 days · from journal property “sleep”
              </span>
            </div>
            <div className="flex items-baseline gap-1">
              <span className="text-[22px] font-bold leading-7 text-[var(--v2-ink)]">7.3</span>
              <span className="text-[12px] text-[var(--v2-ink-faint)]">h avg</span>
            </div>
          </div>

          <svg
            viewBox="0 0 618 154"
            aria-label="Sleep hours bar chart over 30 days averaging 7.3 hours"
            className="h-auto w-full"
          >
            {SLEEP_BARS.map((bar) => (
              <rect
                key={bar.day}
                x={(bar.day * 20.76).toFixed(1)}
                y={150 - bar.height}
                width="15.8"
                height={bar.height}
                rx="3"
                fill={bar.day === SLEEP_BARS.length - 1 ? '#FF671A' : '#F2C3A6'}
              />
            ))}
            <line
              x1="0"
              y1="51"
              x2="618"
              y2="51"
              stroke="currentColor"
              strokeDasharray="3 4"
              className="text-[var(--v2-ink)] opacity-35"
            />
          </svg>

          <div className="flex justify-between text-[11px] text-[var(--v2-ink-faint)]">
            <span>Jul 9</span>
            <span>Jul 24</span>
            <span>Aug 7</span>
          </div>
        </div>
      </BentoTile>

      <BentoTile
        title="Type it like you say it."
        description="Dates, priority, project, tags and repeats, parsed as you type."
      >
        <div className="v2-font-ui flex flex-col gap-3 rounded-[16px] bg-[var(--v2-sheet)] p-3.5 shadow-[var(--v2-obj-shadow)]">
          <div className="rounded-[10px] border-[1.5px] border-[var(--v2-badge-warm-border)] bg-[var(--v2-badge-warm-bg)] px-3 py-2.5 text-[13px] leading-5.25 text-[var(--v2-ink)]">
            Call Mom <span className="text-[var(--v2-accent)]">@sunday 6pm</span>{' '}
            <span className="text-[var(--v2-word-red)]">!high</span>{' '}
            <span className="text-[var(--v2-word-blue)]">+Family</span>{' '}
            <span className="text-[var(--v2-word-violet)]">every week</span>
          </div>

          <div className="flex flex-wrap gap-1.5">
            <span className="v2-feature-badge" data-badge-tone="peach">
              Sun, 6:00 PM
            </span>
            <span className="v2-feature-badge" data-badge-tone="rose">
              High
            </span>
            <span className="v2-feature-badge" data-badge-tone="sky">
              Family
            </span>
            <span className="v2-feature-badge" data-badge-tone="lilac">
              Repeats weekly
            </span>
          </div>

          <span className="v2-font-mono text-[11px] text-[var(--v2-ink-faint)]">
            @date !priority +project #tag [[note]]
          </span>
        </div>
      </BentoTile>
    </div>
  )
}
