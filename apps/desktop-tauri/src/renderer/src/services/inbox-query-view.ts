import type {
  InboxCapturePattern,
  InboxFilingHistoryResponse,
  InboxItemListItem,
  InboxJob,
  InboxJobStatus,
  InboxJobType,
  InboxJobsResponse,
  InboxListResponse,
  InboxStats
} from '@/lib/inbox-client'
import type {
  CapturePatternView,
  FilingHistoryResponse,
  InboxJobsResponse as InboxJobsView,
  InboxListItemView,
  InboxListResponse as InboxListView,
  InboxStatsView
} from '../../../generated/bindings'
import {
  FILING_ACTIONS,
  ITEM_TYPES,
  SOURCES,
  STATUSES,
  date,
  isRecord,
  oneOf
} from './inbox-capture-view'

const JOB_TYPES: readonly InboxJobType[] = [
  'transcription',
  'metadata-scrape',
  'duplicate-detection',
  'suggestion-generation',
  'thumbnail-generation',
  'article-extract'
]
const JOB_STATUSES: readonly InboxJobStatus[] = ['pending', 'running', 'failed', 'complete']
const TRENDS = ['up', 'down', 'stable'] as const

/**
 * `handleGetStats` (main/inbox/queries.ts:178-250). The binding types the ratio `number | null`
 * because serde writes a non-finite f64 as `null`; the core's ratio is tenths over ten, always
 * finite.
 */
export function toStats(view: InboxStatsView): InboxStats {
  return {
    ...view,
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- Electron answers the same partial map (seven types, queries.ts:209-221) under the contract's `Record`
    itemsByType: view.itemsByType as InboxStats['itemsByType'],
    captureProcessRatio: view.captureProcessRatio ?? 0
  }
}

/** `handleGetPatterns` (main/inbox/queries.ts:324-430); `trend` is always `stable` there. */
export function toPattern(view: CapturePatternView): InboxCapturePattern {
  return {
    ...view,
    typeDistribution: view.typeDistribution.map((share) => ({
      type: oneOf(ITEM_TYPES, share.type) ?? 'note',
      count: share.count,
      percentage: share.percentage,
      trend: oneOf(TRENDS, share.trend) ?? 'stable'
    }))
  }
}

/** `toListItem` (main/inbox/domain.ts:112-154): dates as `Date`, absent fields stay absent. */
function toListItem(view: InboxListItemView): InboxItemListItem {
  const metadata = view.metadata ?? null
  return {
    id: view.id,
    type: oneOf(ITEM_TYPES, view.type) ?? 'note',
    title: view.title,
    content: view.content,
    createdAt: new Date(view.createdAt),
    thumbnailUrl: view.thumbnailUrl,
    sourceUrl: view.sourceUrl,
    tags: view.tags,
    isStale: view.isStale,
    processingStatus: oneOf(STATUSES, view.processingStatus) ?? 'complete',
    ...(view.duration != null && { duration: view.duration }),
    ...(view.excerpt != null && { excerpt: view.excerpt }),
    ...(view.pageCount != null && { pageCount: view.pageCount }),
    transcription: view.transcription,
    transcriptionStatus: oneOf(STATUSES, view.transcriptionStatus),
    ...(view.snoozedUntil != null && { snoozedUntil: new Date(view.snoozedUntil) }),
    ...(view.snoozeReason != null && { snoozeReason: view.snoozeReason }),
    ...(view.viewedAt != null && { viewedAt: new Date(view.viewedAt) }),
    captureSource: oneOf(SOURCES, view.captureSource),
    ...(isRecord(metadata) && { metadata })
  }
}

/** `handleListArchived` (main/inbox/queries.ts:252-291). */
export function toListResponse(view: InboxListView): InboxListResponse {
  return { items: view.items.map(toListItem), total: view.total, hasMore: view.hasMore }
}

/** `handleGetFilingHistory` (main/inbox/queries.ts:293-322): `filedAt` as a `Date`. */
export function toFilingHistory(view: FilingHistoryResponse): InboxFilingHistoryResponse {
  return {
    entries: view.entries.map((entry) => ({
      ...entry,
      itemType: oneOf(ITEM_TYPES, entry.itemType) ?? 'note',
      filedAction: oneOf(FILING_ACTIONS, entry.filedAction) ?? 'folder',
      filedAt: new Date(entry.filedAt)
    }))
  }
}

/**
 * `handleGetJobs` (main/inbox/queries.ts:136-176): dates as `Date`. The core's job type and
 * status enums are a subset of the contract's; a job outside it (a newer core) is left out
 * rather than shown as another kind.
 */
export function toJobs(view: InboxJobsView): InboxJobsResponse {
  const jobs: InboxJob[] = []
  for (const job of view.jobs) {
    const type = oneOf(JOB_TYPES, job.type)
    const status = oneOf(JOB_STATUSES, job.status)
    if (!type || !status) continue
    jobs.push({
      ...job,
      type,
      status,
      runAt: new Date(job.runAt),
      payload: isRecord(job.payload) ? job.payload : null,
      result: isRecord(job.result) ? job.result : null,
      startedAt: date(job.startedAt),
      completedAt: date(job.completedAt),
      createdAt: new Date(job.createdAt),
      updatedAt: new Date(job.updatedAt)
    })
  }
  return { jobs }
}
