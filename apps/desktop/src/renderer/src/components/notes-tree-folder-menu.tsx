import {
  Pencil,
  Trash2,
  FolderOpen,
  FilePlus,
  FolderPlus,
  LayoutTemplate,
  X,
  Smile,
  ChevronsDown,
  ChevronsUp
} from '@/lib/icons'
import { ContextMenuItem, ContextMenuSeparator } from '@/components/ui/context-menu'
import { BookmarkMenuItem } from '@/components/sidebar/bookmark-menu-item'
import { VaultLockMenuItem } from '@/components/sidebar/vault-lock-menu-item'
import { OpenTargetMenuItems } from '@/components/sidebar/open-target-menu-items'
import { ShowTasksMenuItem } from '@/components/sidebar/show-tasks-menu-item'
import { folderTabData } from '@/lib/sidebar-tab-data'
import { useFileActionLabels } from '@/hooks/use-file-action-labels'
import type { FolderNode } from '@/components/notes-tree-utils'
import { useT } from '@memry/i18n/renderer'

export interface FolderContextMenuItemsProps {
  folder: FolderNode
  templateName?: string
  onCreateNote: (folderPath: string) => void
  onCreateSubfolder: (folderPath: string) => void
  onSetSubtreeExpanded: (folderPath: string, expanded: boolean) => void
  onSetTemplate: (folderPath: string) => void
  onClearTemplate: (folderPath: string) => void
  onSetIcon: (folderPath: string) => void
  onRemoveIcon: (folderPath: string) => void
  onRevealInFinder: (folderPath: string) => void
  onRename: (folderPath: string) => void
  onDelete: (folderPath: string) => void
}

/** Context-menu rows for an unpaired folder in the sidebar notes tree. */
export function FolderContextMenuItems({
  folder,
  templateName,
  onCreateNote,
  onCreateSubfolder,
  onSetSubtreeExpanded,
  onSetTemplate,
  onClearTemplate,
  onSetIcon,
  onRemoveIcon,
  onRevealInFinder,
  onRename,
  onDelete
}: FolderContextMenuItemsProps): React.JSX.Element {
  const { t } = useT('notes')
  const { t: tCommon } = useT('common')
  const fileActions = useFileActionLabels()

  return (
    <>
      <OpenTargetMenuItems tab={folderTabData(folder.path, folder.icon, folder.iconColor)} />
      <ShowTasksMenuItem location={{ folderPath: folder.path }} />
      <ContextMenuSeparator />
      <ContextMenuItem onClick={() => onCreateNote(folder.path)}>
        <FilePlus className="me-2 h-4 w-4" />
        {t('tree.actions.newNote')}
      </ContextMenuItem>
      <ContextMenuItem onClick={() => onCreateSubfolder(folder.path)}>
        <FolderPlus className="me-2 h-4 w-4" />
        {t('tree.actions.newFolder')}
      </ContextMenuItem>
      <ContextMenuSeparator />
      <ContextMenuItem onClick={() => onSetSubtreeExpanded(folder.path, true)}>
        <ChevronsUp className="me-2 h-4 w-4" />
        {t('tree.actions.expandSubfolders')}
      </ContextMenuItem>
      <ContextMenuItem onClick={() => onSetSubtreeExpanded(folder.path, false)}>
        <ChevronsDown className="me-2 h-4 w-4" />
        {t('tree.actions.collapseSubfolders')}
      </ContextMenuItem>
      <ContextMenuSeparator />
      <ContextMenuItem onClick={() => onSetTemplate(folder.path)}>
        <LayoutTemplate className="me-2 h-4 w-4" />
        {t('tree.actions.setDefaultTemplate')}
        {templateName && <span className="ms-1 text-muted-foreground">({templateName})</span>}
      </ContextMenuItem>
      <ContextMenuItem onClick={() => onClearTemplate(folder.path)}>
        <X className="me-2 h-4 w-4" />
        {t('tree.actions.clearDefaultTemplate')}
      </ContextMenuItem>
      <ContextMenuSeparator />
      <ContextMenuItem onClick={() => onSetIcon(folder.path)}>
        <Smile className="me-2 h-4 w-4" />
        {t('tree.actions.setIcon')}
      </ContextMenuItem>
      {folder.icon && (
        <ContextMenuItem onClick={() => onRemoveIcon(folder.path)}>
          <X className="me-2 h-4 w-4" />
          {t('tree.actions.removeIcon')}
        </ContextMenuItem>
      )}
      <ContextMenuSeparator />
      <BookmarkMenuItem itemType="folder" itemId={folder.path} />
      <VaultLockMenuItem kind="folder" target={folder.path} />
      <ContextMenuSeparator />
      <ContextMenuItem onClick={() => onRevealInFinder(folder.path)}>
        <FolderOpen className="me-2 h-4 w-4" />
        {fileActions.revealInFolder}
      </ContextMenuItem>
      <ContextMenuSeparator />
      <ContextMenuItem onClick={() => onRename(folder.path)}>
        <Pencil className="me-2 h-4 w-4" />
        {t('tree.actions.rename')}
      </ContextMenuItem>
      <ContextMenuItem variant="destructive" onClick={() => onDelete(folder.path)}>
        <Trash2 className="me-2 h-4 w-4" />
        {tCommon('button.delete')}
      </ContextMenuItem>
    </>
  )
}
