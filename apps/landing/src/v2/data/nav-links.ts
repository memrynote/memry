import {
  BookMarked,
  BookOpenText,
  ClipboardCheck,
  Columns2,
  FolderOpen,
  Kanban,
  Library,
  MessageCircleQuestionMark,
  MessageSquareQuote,
  Newspaper,
  PenTool,
  SquarePlay,
  Terminal,
  type LucideIcon
} from 'lucide-react'
import { DOCS_URL, YOUTUBE_URL } from '../../lib/constants'

type NavLink = { label: string; to: string; icon: LucideIcon }
type UseCaseLink = NavLink & { description: string }

export const USE_CASE_LINKS = [
  {
    label: 'Build a second brain',
    description: 'Link ideas across your notes.',
    icon: Library,
    to: '/features/notes'
  },
  {
    label: 'Get things done',
    description: 'Turn inbox items into next actions.',
    icon: ClipboardCheck,
    to: '/features/inbox'
  },
  {
    label: 'Ask your notes',
    description: 'Trace AI answers back to the source.',
    icon: MessageCircleQuestionMark,
    to: '/features/ai-agent'
  },
  {
    label: 'Plan a project',
    description: 'Track tasks on a Kanban board.',
    icon: Kanban,
    to: '/features/tasks'
  },
  {
    label: 'Collect research',
    description: 'Save articles with their source links.',
    icon: BookMarked,
    to: '/features/web-clipper'
  },
  {
    label: 'Think on a canvas',
    description: 'Map out ideas with live note cards.',
    icon: PenTool,
    to: `${DOCS_URL}/user-guide/canvas/overview`
  },
  {
    label: 'Organize your notes',
    description: 'Group notes by tag or property.',
    icon: FolderOpen,
    to: `${DOCS_URL}/user-guide/notes/properties-tags`
  },
  {
    label: 'Developer workflows',
    description: 'Script your vault from the terminal.',
    icon: Terminal,
    to: '/cli'
  }
] as const satisfies readonly UseCaseLink[]

export const LEARN_LINKS = [
  { label: 'Documentation', icon: BookOpenText, to: DOCS_URL },
  { label: 'YouTube', icon: SquarePlay, to: YOUTUBE_URL },
  { label: 'Blog', icon: Newspaper, to: '/blog' },
  { label: 'Compare', icon: Columns2, to: '/compare' },
  { label: 'Testimonials', icon: MessageSquareQuote, to: '/testimonials' }
] as const satisfies readonly NavLink[]
