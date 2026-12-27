import type { z } from 'zod'
import type {
  ProjectCreateSchema,
  ProjectLinkItemSchema,
  ProjectListForItemSchema,
  ProjectSetHomeNoteSchema,
  ProjectSetLinkPinnedSchema,
  ProjectCaptureUrlSchema,
  ProjectImportFilesSchema,
  ProjectUpdateSchema,
  StatusCreateSchema,
  TaskCreateSchema,
  TaskListSchema,
  TaskUpdateSchema,
  Project,
  ProjectContents,
  ProjectWithStats,
  RepeatConfig,
  Status,
  TaskActivityListInput,
  TaskActivityListResponse,
  TaskCreateResponse,
  Task as DomainTask,
  ProjectListResponse,
  ProjectWithStatuses,
  TaskMoveInput,
  TaskStats
} from '@memry/contracts/tasks-api'
import type {
  ProjectLinkView as ProjectLink,
  ProjectRefView as ProjectRef
} from '../../../generated/bindings'

export type ProjectCreateInput = z.input<typeof ProjectCreateSchema>
export type ProjectUpdateInput = z.input<typeof ProjectUpdateSchema>
export type ProjectLinkItemInput = z.input<typeof ProjectLinkItemSchema>
export type ProjectSetHomeNoteInput = z.input<typeof ProjectSetHomeNoteSchema>
export type ProjectSetLinkPinnedInput = z.input<typeof ProjectSetLinkPinnedSchema>
export type ProjectCaptureUrlInput = z.input<typeof ProjectCaptureUrlSchema>
export type ProjectImportFilesInput = z.input<typeof ProjectImportFilesSchema>

export interface ProjectCaptureUrlResponse {
  success: boolean
  noteId?: string
  error?: string
}

export interface ProjectImportFilesResponse {
  success: boolean
  linked: string[]
  failed: { path: string; error: string }[]
}
export type ProjectItemType = z.input<typeof ProjectListForItemSchema>['itemType']
export type StatusCreateInput = z.input<typeof StatusCreateSchema>
export type TaskCreateInput = z.input<typeof TaskCreateSchema>
export type TaskUpdateInput = z.input<typeof TaskUpdateSchema>
export type TaskListOptions = z.input<typeof TaskListSchema>

export type {
  Project,
  ProjectLink,
  ProjectRef,
  ProjectListResponse,
  ProjectWithStats,
  ProjectWithStatuses,
  RepeatConfig,
  Status,
  TaskCreateResponse,
  TaskMoveInput,
  TaskStats
}

// Reads also accept older rows without a duration. Write responses always carry it.
export type Task = Omit<DomainTask, 'durationMinutes' | 'isRepeating'> & {
  durationMinutes?: number | null
}
export type TaskListItem = Task

export interface TaskListResponse {
  tasks: Task[]
  total: number
  hasMore: boolean
}

export interface TaskCreatedEvent {
  task: Task
}

export interface TaskUpdatedEvent {
  id: string
  task: Task
  changes: Partial<Task>
}

export interface TaskDeletedEvent {
  id: string
}

export interface TaskCompletedEvent {
  id: string
  task: Task
}

export interface TaskMovedEvent {
  id: string
  task: Task
}

export interface ProjectCreatedEvent {
  project: Project
}

export interface ProjectUpdatedEvent {
  id: string
  project: Project
}

export interface ProjectDeletedEvent {
  id: string
}

type TaskMutationResponse = Promise<TaskCreateResponse>
/** `nextOccurrence`: the task a repeating completion created, null when none was. */
type TaskCompleteResponse = Promise<
  TaskCreateResponse & {
    nextOccurrence?: { id: string; dueDate: string } | null
    nextOccurrenceTask?: Task | null
  }
>
type StatusMutationResponse = Promise<{ success: boolean; status: Status | null; error?: string }>
type ProjectMutationResponse = Promise<{
  success: boolean
  project: Project | null
  error?: string
}>
type SuccessResponse = Promise<{ success: boolean; error?: string }>
type BulkResponse = Promise<{ success: boolean; count: number; error?: string }>

export interface TasksClientAPI {
  create: (input: TaskCreateInput) => Promise<TaskCreateResponse>
  get: (id: string) => Promise<Task | null>
  update: (input: TaskUpdateInput) => Promise<TaskCreateResponse>
  delete: (id: string) => SuccessResponse
  list: (options?: TaskListOptions) => Promise<TaskListResponse>
  complete: (input: {
    id: string
    completedAt?: string
    recordOnly?: boolean
  }) => TaskCompleteResponse
  uncomplete: (id: string) => TaskMutationResponse
  archive: (id: string) => SuccessResponse
  unarchive: (id: string) => SuccessResponse
  move: (input: TaskMoveInput) => TaskMutationResponse
  reorder: (taskIds: string[], positions: number[]) => SuccessResponse
  duplicate: (id: string) => TaskMutationResponse
  getSubtasks: (parentId: string) => Promise<Task[]>
  convertToSubtask: (taskId: string, parentId: string) => TaskMutationResponse
  convertToTask: (taskId: string) => TaskMutationResponse
  createProject: (input: ProjectCreateInput) => ProjectMutationResponse
  getProject: (id: string) => Promise<ProjectWithStatuses | null>
  updateProject: (input: ProjectUpdateInput) => ProjectMutationResponse
  deleteProject: (id: string) => SuccessResponse
  listProjects: () => Promise<ProjectListResponse>
  archiveProject: (id: string) => SuccessResponse
  reorderProjects: (projectIds: string[], positions: number[]) => SuccessResponse
  linkProjectItem: (input: ProjectLinkItemInput) => SuccessResponse
  unlinkProjectItem: (input: ProjectLinkItemInput) => SuccessResponse
  listProjectLinks: (projectId: string) => Promise<ProjectLink[]>
  captureUrlToProject: (input: ProjectCaptureUrlInput) => Promise<ProjectCaptureUrlResponse>
  importFilesToProject: (input: ProjectImportFilesInput) => Promise<ProjectImportFilesResponse>
  listProjectContents: (projectId: string) => Promise<ProjectContents>
  setProjectLinkPinned: (input: ProjectSetLinkPinnedInput) => ProjectMutationResponse
  setProjectHomeNote: (input: ProjectSetHomeNoteInput) => ProjectMutationResponse
  listForItem: (itemType: ProjectItemType, itemId: string) => Promise<ProjectRef[]>
  createStatus: (input: StatusCreateInput) => StatusMutationResponse
  updateStatus: (id: string, updates: Partial<Status>) => SuccessResponse
  deleteStatus: (id: string) => SuccessResponse
  reorderStatuses: (statusIds: string[], positions: number[]) => SuccessResponse
  listStatuses: (projectId: string) => Promise<Status[]>
  getTags: () => Promise<Array<{ tag: string; count: number }>>
  bulkComplete: (ids: string[]) => BulkResponse
  bulkDelete: (ids: string[]) => BulkResponse
  bulkMove: (ids: string[], projectId: string) => BulkResponse
  bulkArchive: (ids: string[]) => BulkResponse
  getStats: () => Promise<TaskStats>
  getToday: () => Promise<TaskListResponse>
  getUpcoming: (days?: number) => Promise<TaskListResponse>
  getOverdue: () => Promise<TaskListResponse>
  getLinkedTasks: (noteId: string) => Promise<Task[]>
  getActivity: (input: TaskActivityListInput) => Promise<TaskActivityListResponse>
}
