/**
 * Tab Icon Component
 * Maps tab types to Hugeicons
 * Memoized to prevent unnecessary re-renders
 */

import { memo } from 'react'
import {
  Star,
  CheckCircle,
  Folder,
  FileText,
  Search,
  Settings,
  Bookmark,
  File,
  LayoutTemplate,
  FileType2,
  Image,
  Music,
  Video,
  Bot,
  PenTool,
  Tag
} from '@/lib/icons'
import {
  PageCalendarIcon,
  PageGraphIcon,
  PageHomeIcon,
  PageInboxIcon,
  PageJournalIcon,
  PageTasksIcon
} from '@/lib/icons/page-icons'
import type { TabType } from '@/contexts/tabs/types'
import { cn } from '@/lib/utils'
import { TagGlyph } from '@/features/tag-fields/object-avatar'
import { useOptionalObjectIdentity } from '@/features/tag-fields/use-optional-object-identity'
import { NoteIconDisplay } from '@/lib/render-note-icon'
import { ProjectIcon } from '@/components/tasks/project-icon'
import { useTasksOptional } from '@/contexts/tasks'

interface TabIconProps {
  /** Tab type for default icon lookup */
  type: TabType
  /** Optional override icon name */
  icon?: string
  /** Optional emoji (overrides icon) */
  emoji?: string | null
  /** Pastel background color ID for note/folder/canvas icons */
  iconColor?: string | null
  /** Entity the tab points at — project tabs resolve their icon/color from it */
  entityId?: string
  /** CSS classes */
  className?: string
}

/**
 * Icon component mapping for tab icons
 */
const ICON_COMPONENTS: Record<string, React.ComponentType<{ className?: string }>> = {
  // Core icons
  inbox: PageInboxIcon,
  home: PageHomeIcon,
  'list-checks': PageTasksIcon,
  star: Star,
  calendar: PageCalendarIcon,
  'check-circle': CheckCircle,
  folder: Folder,
  'file-text': FileText,
  'book-open': PageJournalIcon,
  search: Search,
  settings: Settings,
  bookmark: Bookmark,
  file: File,
  'layout-template': LayoutTemplate,
  // File type icons
  'file-pdf': FileType2,
  'file-image': Image,
  'file-audio': Music,
  'file-video': Video,
  graph: PageGraphIcon,
  bot: Bot,
  'pen-tool': PenTool,
  tag: Tag
}

/**
 * Default icon mapping for tab types
 */
const TYPE_TO_ICON: Record<TabType, string> = {
  home: 'home',
  inbox: 'inbox',
  calendar: 'calendar',
  tasks: 'list-checks', // New unified tasks tab
  'all-tasks': 'list-checks',
  today: 'star',
  completed: 'check-circle',
  project: 'folder',
  note: 'file-text',
  file: 'file', // Non-markdown files (icon overridden based on file type)
  folder: 'folder', // Folder view
  journal: 'book-open',
  search: 'search',
  collection: 'bookmark',
  'template-editor': 'layout-template',
  graph: 'graph',
  tags: 'tag',
  tag: 'tag',
  'agent-chat': 'bot',
  canvas: 'pen-tool',
  'virtual-note': 'file-text'
}

/**
 * Project tabs show the project's own emoji/icon tinted with its color, and the
 * project color dot when no custom icon is set — the same treatment the sidebar
 * drop zones and project picker use. Reading from the tasks context instead of
 * the stored tab icon keeps an open tab in sync when the project is edited.
 */
const ProjectTabIcon = ({
  projectId,
  className
}: {
  projectId: string
  className?: string
}): React.JSX.Element => {
  const tasksContext = useTasksOptional()
  const project = tasksContext?.projects.find((p) => p.id === projectId)

  if (!project) return <Folder className={cn('shrink-0', className)} />

  return (
    <ProjectIcon
      icon={project.icon}
      color={project.color}
      className={cn('shrink-0', className)}
      fallback={
        <span
          className={cn('inline-flex shrink-0 items-center justify-center', className)}
          aria-hidden="true"
        >
          <span
            data-testid="project-tab-color-dot"
            className="size-2.5 rounded-full"
            style={{ backgroundColor: project.color }}
          />
        </span>
      }
    />
  )
}

const NoteTabIcon = ({
  noteId,
  className,
  fallback
}: {
  noteId: string
  className?: string
  fallback: React.JSX.Element
}): React.JSX.Element => {
  const identity = useOptionalObjectIdentity(noteId)
  if (!identity) return fallback
  return <TagGlyph look={identity} className={className} />
}

/**
 * Renders the appropriate icon for a tab
 * If emoji is provided, renders emoji instead of icon
 * Memoized to prevent unnecessary re-renders
 */
const TabIconComponent = ({
  type,
  icon,
  emoji,
  iconColor,
  entityId,
  className
}: TabIconProps): React.JSX.Element => {
  if (type === 'project' && entityId) {
    return <ProjectTabIcon projectId={entityId} className={className} />
  }

  if (emoji) {
    const isBadgeTab = type === 'note' || type === 'folder' || type === 'canvas'
    if (isBadgeTab) {
      return (
        <NoteIconDisplay
          value={emoji}
          badge
          iconColor={iconColor}
          badgeClassName="size-[18px] rounded-[5px] text-[11px]"
        />
      )
    }
    return (
      <NoteIconDisplay
        value={emoji}
        className={cn('shrink-0 text-center leading-none', className)}
      />
    )
  }

  // Use provided icon name or fall back to type-based default
  const iconName = icon || TYPE_TO_ICON[type] || 'file'
  const IconComponent = ICON_COMPONENTS[iconName] || File
  const plain = <IconComponent className={cn('shrink-0', className)} />

  if (type === 'note' && entityId) {
    return <NoteTabIcon noteId={entityId} className={className} fallback={plain} />
  }
  return plain
}

export const TabIcon = memo(TabIconComponent)

export default TabIcon
