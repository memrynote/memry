import {
  Brain,
  Briefcase,
  GraduationCap,
  Laptop,
  PenLine,
  Rocket,
  Sparkles,
  type LucideIcon
} from 'lucide-react'

export type UseCasePersonaId =
  | 'knowledge-workers'
  | 'students'
  | 'freelancers'
  | 'adhd'
  | 'writers'
  | 'founders'
  | 'personal'

export interface V2UseCasePersona {
  readonly id: UseCasePersonaId
  readonly number: string
  readonly title: string
  readonly icon: LucideIcon
  readonly painStart: string
  readonly painMuted: string
  readonly description: string
  readonly features: readonly string[]
  readonly workflow: readonly string[]
}

export const V2_USE_CASE_PERSONAS: readonly V2UseCasePersona[] = [
  {
    id: 'knowledge-workers',
    number: '01',
    title: 'Knowledge workers',
    icon: Laptop,
    painStart: 'My notes are in one app,',
    painMuted: 'tasks in another, and nothing connects.',
    description:
      'Stop switching between Notion, Todoist and a journal app. memrynote keeps research, tasks and daily reflections in one local-first workspace, with wiki links that build a knowledge graph as you write.',
    features: [
      '[[Wiki links]] and backlinks',
      'Full-text and semantic search',
      'Plain Markdown files you own',
      'Optional folder suggestions, made on device'
    ],
    workflow: [
      'Capture ideas in Inbox',
      'Process into linked notes',
      'Track action items as tasks',
      'Reflect in the journal'
    ]
  },
  {
    id: 'students',
    number: '02',
    title: 'Students',
    icon: GraduationCap,
    painStart: 'Lecture notes everywhere,',
    painMuted: 'deadlines slipping through the cracks.',
    description:
      'One workspace for lecture notes, assignments and study schedules. Link ideas across courses, see deadlines on the calendar, and build a knowledge base that grows with you.',
    features: [
      'A daily journal for study logs',
      'A folder of notes for each course',
      'Repeating task deadlines',
      'Calendar and Kanban views'
    ],
    workflow: [
      'Journal study sessions',
      'Link notes across courses',
      'Track assignments on a board',
      'Review with search'
    ]
  },
  {
    id: 'freelancers',
    number: '03',
    title: 'Freelancers',
    icon: Briefcase,
    painStart: 'Client context is spread',
    painMuted: 'across five different apps.',
    description:
      'Keep every client in one vault: meeting notes, deliverables, invoices and timelines. Switch between a board for active work and the calendar for deadlines without leaving the app.',
    features: [
      'A project hub for each client',
      'A Kanban board for deliverables',
      'Daily planning in the journal',
      'Typed properties for status, dates and relations'
    ],
    workflow: [
      'Capture requests in Inbox',
      'Plan deliverables on a board',
      'Log the day in the journal',
      'Sort clients with properties'
    ]
  },
  {
    id: 'adhd',
    number: '04',
    title: 'ADHD brains',
    icon: Brain,
    painStart: 'Thoughts vanish',
    painMuted: 'before I can organize them.',
    description:
      'Capture first, organize later. The Inbox holds your thoughts so your head does not have to. When you are ready, filing takes one keystroke, and with AI turned on, a model on your device suggests where things go.',
    features: [
      'Quick capture into one Inbox',
      'Optional folder suggestions, made on device',
      'A gentle daily journal',
      'No forced organization'
    ],
    workflow: [
      'Brain-dump into Inbox',
      'Process when you are ready',
      'File with one keystroke',
      'Build structure slowly'
    ]
  },
  {
    id: 'writers',
    number: '05',
    title: 'Writers',
    icon: PenLine,
    painStart: 'Ideas scatter',
    painMuted: 'across drafts and sticky notes.',
    description:
      'A Markdown editor that connects your ideas. Wiki links tie research, characters and plot threads together, and backlinks show connections between drafts you did not plan.',
    features: [
      'A Markdown editor with a full-width mode',
      '[[Wiki links]] between drafts',
      'Backlinks for research threads',
      'Version history for every note'
    ],
    workflow: [
      'Catch sparks in Inbox',
      'Draft in the editor',
      'Link research with wiki links',
      'Look back through versions'
    ]
  },
  {
    id: 'founders',
    number: '06',
    title: 'Founders',
    icon: Rocket,
    painStart: 'Strategy docs, tasks and reflections',
    painMuted: 'live in ten different tabs.',
    description:
      'Run your company from one workspace. Strategy docs link to action items, goals sit next to daily standups, and sync is end-to-end encrypted, so the server never sees a word you wrote.',
    features: [
      'Notes, tasks, calendar and journal in one app',
      'End-to-end encrypted sync',
      'Kanban boards for sprint planning',
      'A journal for founder reflections'
    ],
    workflow: [
      'Plan strategy in notes',
      'Break it into tasks',
      'Journal daily reflections',
      'Review progress on the calendar'
    ]
  },
  {
    id: 'personal',
    number: '07',
    title: 'Personal productivity',
    icon: Sparkles,
    painStart: 'Life admin is overwhelming',
    painMuted: 'and nothing has a home.',
    description:
      'Give every thought, task and plan a home. From grocery lists to long-term goals, from morning pages to habits: private, yours, and in one place.',
    features: [
      'A quick capture Inbox',
      'A reflective daily journal',
      'Subtasks and repeating tasks',
      'Private on your device, encrypted when it syncs'
    ],
    workflow: [
      'Capture through the day',
      'Sort it each evening',
      'Repeat habits as tasks',
      'Reflect each morning'
    ]
  }
]
