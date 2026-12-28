import type { DemoSceneId } from '../types'
import {
  BentoTile,
  ChapterHeading,
  DemoJumpButton,
  RailChapter,
  TaskStatusGlyph
} from './V2Primitives'

const TODAY_EVENTS: readonly { id: string; title: string; time: string }[] = [
  { id: 'ferry', title: 'Ferry to Cacilhas', time: '10:00 – 11:30' },
  { id: 'dinner', title: 'Dinner with Mina', time: '20:00 – 22:00' }
]

const TODAY_TASKS: readonly {
  id: string
  title: string
  status: 'progress-amber' | 'progress-blue'
}[] = [
  { id: 'ferry-times', title: 'Check ferry times', status: 'progress-amber' },
  { id: 'sardine-place', title: 'Book the sardine place', status: 'progress-amber' },
  { id: 'share-itinerary', title: 'Share itinerary with Mina', status: 'progress-blue' }
]

const ON_THIS_DAY_CARDS: readonly {
  id: string
  date: string
  age: string
  excerpt: string
  cardClass: string
  opacityClass: string
}[] = [
  {
    id: '2025',
    date: 'Aug 7, 2025',
    age: '1 year ago',
    excerpt: 'Moved the desk to the window. Wrote two pages before anyone was awake.',
    cardClass: 'v2-otd-card-0',
    opacityClass: 'opacity-100'
  },
  {
    id: '2024',
    date: 'Aug 7, 2024',
    age: '2 years ago',
    excerpt: 'Mina’s birthday. We got lost in Alfama and found the sardine place.',
    cardClass: 'v2-otd-card-1',
    opacityClass: 'opacity-[0.92]'
  },
  {
    id: '2023',
    date: 'Aug 7, 2023',
    age: '3 years ago',
    excerpt: 'Too hot to think. Started a list of places to go next summer.',
    cardClass: 'v2-otd-card-2',
    opacityClass: 'opacity-80'
  }
]

export function V2JournalSection({ onJumpToDemo }: { onJumpToDemo: (scene: DemoSceneId) => void }) {
  return (
    <RailChapter id="v2-journal">
      <ChapterHeading line1="Write today." line2="Find it in five years." />

      <div className="flex w-full max-w-[1080px] flex-col gap-[18px]">
        <div className="grid grid-cols-1 gap-[18px] lg:grid-cols-[714fr_348fr]">
          <BentoTile
            title="A page for every day."
            description="Today’s schedule and tasks sit beside it, so the day writes half of itself."
            titleMaxWidthClass="max-w-[620px]"
          >
            <div className="v2-obj flex min-h-[372px] flex-col overflow-hidden lg:flex-row">
              <div className="flex shrink-0 flex-col gap-[10px] px-5 py-4 sm:px-7 sm:py-[18px] lg:w-[430px]">
                <div className="flex items-center gap-2">
                  <span className="v2-font-ui text-[12px] leading-[16px] text-[var(--v2-ink-soft)]">
                    2026 / August / 7
                  </span>
                  <span className="v2-font-ui inline-flex h-[18px] items-center rounded-full bg-[color-mix(in_oklab,var(--v2-word-orange)_16%,transparent)] px-[7px] text-[10px] font-semibold leading-[12px] tracking-[0.06em] text-[var(--v2-word-orange)]">
                    TODAY
                  </span>
                </div>

                <h3 className="v2-font-heading pt-[6px] text-[26px] font-medium leading-[32px] tracking-[-0.02em] text-[var(--v2-ink)] lg:text-[30px] lg:leading-[36px]">
                  Friday, August 7
                </h3>

                <div className="flex gap-[6px]">
                  <span className="v2-font-ui inline-flex h-[21px] items-center rounded-full bg-[color-mix(in_oklab,var(--v2-word-violet)_16%,transparent)] px-[9px] text-[11px] leading-[14px] text-[var(--v2-word-violet)]">
                    daily
                  </span>
                  <span className="v2-font-ui inline-flex h-[21px] items-center rounded-full bg-[color-mix(in_oklab,var(--v2-word-red)_16%,transparent)] px-[9px] text-[11px] leading-[14px] text-[var(--v2-word-red)]">
                    travel
                  </span>
                </div>

                <p className="v2-font-ui pt-1 text-[14px] leading-[22px] text-[var(--v2-ink)]">
                  First morning in Lisbon. Slept badly, walked it off along the river.
                </p>

                <p className="v2-font-ui pt-1 text-[16px] font-bold leading-[20px] text-[var(--v2-ink)]">
                  Schedule
                </p>

                <div className="v2-font-ui flex flex-col gap-[5px] text-[14px] leading-[21px] text-[var(--v2-ink)]">
                  <p>
                    · 09:00 Coffee at the kiosk from{' '}
                    <span className="text-[var(--v2-word-orange)]">Lisbon Notes</span>
                  </p>
                  <p>· 13:30 Tram 28, early, before the crowds</p>
                  <p>
                    · 20:00 Dinner with Mina at the{' '}
                    <span className="text-[var(--v2-word-orange)]">sardine place</span>
                  </p>
                </div>

                <p className="v2-font-ui pt-[6px] text-[14px] italic leading-[18px] text-[var(--v2-ink-faint)]">
                  What’s on your mind today...
                </p>
              </div>

              <div className="grid flex-1 grid-cols-1 gap-4 border-t border-[var(--v2-rule)] bg-[color-mix(in_oklab,var(--v2-ink)_2.5%,transparent)] px-5 py-4 sm:grid-cols-2 sm:px-7 lg:flex lg:flex-col lg:gap-3 lg:border-s lg:border-t-0 lg:px-4 lg:py-[18px]">
                <div className="flex flex-col gap-2.5 lg:gap-3">
                  <span className="v2-font-ui text-[11px] font-semibold leading-[14px] tracking-[0.06em] text-[var(--v2-ink-faint)]">
                    TODAY
                  </span>
                  {TODAY_EVENTS.map((ev) => (
                    <div key={ev.id} className="flex gap-2">
                      <span className="h-[34px] w-[2px] shrink-0 rounded-[2px] bg-[var(--v2-word-blue)]" />
                      <div className="flex flex-col gap-[1px]">
                        <span className="v2-font-ui text-[12px] font-medium leading-[16px] text-[var(--v2-ink)]">
                          {ev.title}
                        </span>
                        <span className="v2-font-mono text-[10px] leading-[12px] text-[var(--v2-ink-faint)]">
                          {ev.time}
                        </span>
                      </div>
                    </div>
                  ))}
                </div>

                <div className="flex flex-col gap-2.5 lg:gap-3 lg:pt-2">
                  <div className="flex items-center justify-between">
                    <span className="v2-font-ui text-[11px] font-semibold leading-[14px] tracking-[0.06em] text-[var(--v2-ink-faint)]">
                      TASKS
                    </span>
                    <span className="v2-font-ui inline-flex h-[18px] items-center rounded-full bg-[color-mix(in_oklab,var(--v2-word-red)_16%,transparent)] px-[7px] text-[10px] leading-[12px] text-[var(--v2-word-red)]">
                      1 overdue
                    </span>
                  </div>
                  {TODAY_TASKS.map((task) => (
                    <div key={task.id} className="flex items-center gap-2">
                      <TaskStatusGlyph variant={task.status} size={13} />
                      <span className="v2-font-ui truncate text-[12px] leading-[16px] text-[var(--v2-ink)]">
                        {task.title}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          </BentoTile>

          <BentoTile
            title="On this day."
            description="The same date, one, two and three years back."
            titleMaxWidthClass="max-w-[292px]"
          >
            <div className="v2-otd-stack flex flex-col gap-[10px]">
              {ON_THIS_DAY_CARDS.map((card) => (
                <div
                  key={card.id}
                  className={`v2-otd-card v2-obj ${card.cardClass} ${card.opacityClass} flex flex-col gap-[6px] !rounded-[14px] px-4 py-[14px]`}
                >
                  <div className="flex items-baseline justify-between gap-2">
                    <span className="v2-font-ui text-[12px] font-semibold leading-[16px] text-[var(--v2-ink)]">
                      {card.date}
                    </span>
                    <span className="v2-font-ui text-[11px] leading-[14px] text-[var(--v2-word-orange)]">
                      {card.age}
                    </span>
                  </div>
                  <p className="v2-font-ui text-[12.5px] leading-[19px] text-[var(--v2-ink-soft)]">
                    {card.excerpt}
                  </p>
                </div>
              ))}
            </div>
          </BentoTile>
        </div>
      </div>

      <DemoJumpButton
        label="Open today’s page in the demo"
        scene="journal"
        onJump={onJumpToDemo}
        more={{ to: '/features/journal', label: 'More on the journal' }}
      />
    </RailChapter>
  )
}
