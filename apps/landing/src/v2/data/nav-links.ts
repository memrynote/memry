import {
  BookOpenText,
  Columns2,
  MessageSquareQuote,
  Newspaper,
  SquarePlay,
  type LucideIcon
} from 'lucide-react'
import { DOCS_URL, YOUTUBE_URL } from '../../lib/constants'

type NavLink = { label: string; to: string; icon: LucideIcon }

export const LEARN_LINKS = [
  { label: 'Documentation', icon: BookOpenText, to: DOCS_URL },
  { label: 'YouTube', icon: SquarePlay, to: YOUTUBE_URL },
  { label: 'Blog', icon: Newspaper, to: '/blog' },
  { label: 'Compare', icon: Columns2, to: '/compare' },
  { label: 'Testimonials', icon: MessageSquareQuote, to: '/testimonials' }
] as const satisfies readonly NavLink[]
