import type {
  HeaderTagEdit,
  Note as ContractNote,
  NoteListItem as ContractListItem,
  NoteUpdateResponse as UpdateReply
} from '@memry/contracts/notes-api'
import type { PlainChecklistsOption } from '@memry/contracts/plain-checklists'
import type { PropertyType, SelectOption } from '@memry/contracts/property-types'
import type {
  DeletedAttachment,
  FileView,
  FolderView,
  NoteListItemView,
  PropertyDefinitionView,
  SavedAttachment,
  TitleMatchView,
  VersionView,
  WikiLinkPreviewView
} from '../../../generated/bindings'

export type Note = ContractNote & { properties: Record<string, unknown> }
export type NoteListItem = ContractListItem &
  Pick<NoteListItemView, 'taskIds' | 'fileType'> & {
    mimeType?: string | null
    fileSize?: number | null
  }
export type FileMetadata = Omit<
  FileView,
  'created' | 'modified' | 'transcription' | 'transcriptionStatus'
> &
  Pick<Note, 'created' | 'modified'> &
  Partial<Pick<FileView, 'transcription' | 'transcriptionStatus'>>

export interface NoteCreateInput extends PlainChecklistsOption {
  title: string
  content?: string
  folder?: string
  tags?: string[]
  template?: string
  properties?: Record<string, unknown>
  emoji?: string | null
  iconColor?: string | null
}

export interface NoteUpdateInput {
  id: string
  title?: string
  content?: string
  headerTags?: HeaderTagEdit
  frontmatter?: Record<string, unknown>
  emoji?: string | null
  iconColor?: string | null
}

export interface NoteListOptions {
  folder?: string
  tags?: string[]
  sortBy?: 'modified' | 'created' | 'title'
  sortOrder?: 'asc' | 'desc'
  limit?: number
  offset?: number
  fields?: 'full' | 'tree'
  includeJournals?: boolean
}

export type NoteMutationResult = { success: boolean; error?: string }
export type NoteCreateResponse = NoteMutationResult & { note: Note | null }
export type NoteUpdateResponse = NoteCreateResponse & Pick<UpdateReply, 'tagTemplate'>
export type NoteListResponse = { notes: NoteListItem[]; total: number; hasMore: boolean }
export type RestoreVersionResponse = NoteCreateResponse
export type AppendBlocksResponse = NoteMutationResult & { targetPath?: string }
export type AttachmentResult = NoteMutationResult & Partial<SavedAttachment>
export type AttachmentUploadFile = Pick<File, 'name' | 'arrayBuffer'>
export type DeleteAttachmentResponse = NoteMutationResult & Partial<DeletedAttachment>
export type ExportNoteResponse = NoteMutationResult & { path?: string }
export type NotePositionsResponse = NoteMutationResult & { positions: Record<string, number> }

export type FolderInfo = Pick<FolderView, 'path'> & Partial<Pick<FolderView, 'icon' | 'iconColor'>>
export type FolderConfig = Omit<FolderInfo, 'path'> & { template?: string; inherit?: boolean }

export type SnapshotListItem = Omit<VersionView, 'reason' | 'outsideWrite'> & {
  reason: 'manual' | 'auto' | 'timer' | 'significant'
}
export type SnapshotDetail = SnapshotListItem & { fileContent: string }
export type WikiLinkTitleResolutions = Record<string, TitleMatchView | null>
export type WikiLinkPreview = Omit<WikiLinkPreviewView, 'body' | 'iconColor'> & {
  iconColor?: string | null
  bodyText: string | null
}

export type PropertyDefinition = Omit<PropertyDefinitionView, 'type'> & {
  type: Exclude<PropertyType, 'project'> | 'rating'
}
export interface CreatePropertyDefinitionInput {
  name: string
  type: Exclude<PropertyType, 'relation' | 'project'>
  options?: SelectOption[]
  defaultValue?: unknown
  color?: string
}
export type UpdatePropertyDefinitionInput = Partial<CreatePropertyDefinitionInput> & {
  name: string
}
export type CreatePropertyDefinitionResponse = NoteMutationResult & {
  definition: PropertyDefinition | null
}
