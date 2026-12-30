import { Link } from 'react-router'
import { PageHead } from '@/components/shared/PageHead'
import { V2FinalCta } from '@/v2/components/V2ClosingSections'
import { V2DownloadSplitButton } from '@/v2/components/V2DownloadSplitButton'
import {
  V2ArrowRightIcon,
  V2EyebrowBadge,
  V2PageHero,
  V2ShowcaseFrame,
  V2TwoColFaq,
  V2WorksWithStrip
} from '@/v2/components/V2InnerPrimitives'
import { V2PageShell } from '@/v2/components/V2PageShell'
import { TASKS_FAQ, TASKS_WORKS_WITH } from '@/v2/pages/tasks/tasks-data'
import { TasksProjectsChapter, TasksViewsChapter } from '@/v2/pages/tasks/TasksProjectsAndViews'
import { TasksQuickAddBento } from '@/v2/pages/tasks/TasksQuickAddBento'

function TasksBadgeIcon() {
  return (
    <svg width="13" height="13" viewBox="0 0 24 24" aria-hidden="true" className="shrink-0">
      <rect
        x="3"
        y="3"
        width="18"
        height="18"
        rx="3"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
      />
      <path
        d="m8 12 3 3 5-6"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  )
}

export function TasksFeaturePage() {
  return (
    <>
      <PageHead page="tasks" faqs={TASKS_FAQ} />
      <V2PageShell contentId="v2-tasks-content">
        {({ theme }) => (
          <main className="flex w-full flex-col">
            <V2PageHero
              badge={
                <V2EyebrowBadge tone="warm" icon={<TasksBadgeIcon />}>
                  Tasks
                </V2EyebrowBadge>
              }
              line1="From thought to done,"
              line2="without the forms."
              subtitle="Type a task the way you would say it. memrynote reads the date, priority, project and repeat. Projects, custom statuses and subtasks hold the rest, in a list or on a board."
              actions={
                <>
                  <V2DownloadSplitButton location="tasks-hero" />
                  <Link to="/features" className="v2-btn v2-btn-ghost">
                    <span>All features</span>
                    <V2ArrowRightIcon />
                  </Link>
                </>
              }
            >
              <V2ShowcaseFrame
                theme={theme}
                lightSrc="/hero-v2/light/tasks.webp"
                darkSrc="/hero-v2/dark/tasks.webp"
                alt="MemryNote Tasks view organized by overdue, today, and upcoming with an open task drawer and sub-issues"
                companion={{
                  kind: 'iphone',
                  side: 'end',
                  lightSrc: '/hero-v2/iphone/light/tasks.webp',
                  darkSrc: '/hero-v2/iphone/dark/tasks.webp',
                  alt: 'MemryNote iPhone Tasks list showing overdue, today, project badges, priorities, and subtasks'
                }}
              />
            </V2PageHero>

            <TasksQuickAddBento />
            <TasksProjectsChapter />
            <TasksViewsChapter />

            <V2WorksWithStrip
              heading="Works with"
              headingMuted="the rest."
              items={TASKS_WORKS_WITH}
            />

            <V2TwoColFaq
              id="tasks-faq"
              eyebrow="FAQ"
              title="Tasks, answered."
              subtitle="Something else? Email hey@memrynote.com."
              items={TASKS_FAQ}
              moreLink={{ label: 'Read all FAQs', to: '/faq' }}
            />

            <V2FinalCta location="tasks-closing" secondaryAction="pricing" />
          </main>
        )}
      </V2PageShell>
    </>
  )
}
