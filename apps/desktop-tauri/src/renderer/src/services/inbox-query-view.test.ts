import { describe, expect, it } from 'vitest'
import type {
  CapturePatternView,
  InboxJobView,
  InboxListItemView,
  InboxStatsView
} from '../../../generated/bindings'
import { toFilingHistory, toJobs, toListResponse, toPattern, toStats } from './inbox-query-view'

const job = (overrides: Partial<InboxJobView>): InboxJobView => ({
  id: 'job-1',
  itemId: 'item-1',
  type: 'transcription',
  status: 'pending',
  runAt: '2026-05-05T10:00:00.000Z',
  attempts: 0,
  maxAttempts: 3,
  payload: null,
  result: null,
  lastError: null,
  startedAt: null,
  completedAt: null,
  createdAt: '2026-05-05T09:59:00.000Z',
  updatedAt: '2026-05-05T09:59:30.000Z',
  ...overrides
})

const listItem = (overrides: Partial<InboxListItemView>): InboxListItemView => ({
  id: 'item-1',
  type: 'link',
  title: 'Example',
  content: null,
  createdAt: '2026-05-01T08:00:00.000Z',
  thumbnailUrl: null,
  sourceUrl: null,
  tags: [],
  isStale: false,
  processingStatus: 'complete',
  transcription: null,
  transcriptionStatus: null,
  captureSource: null,
  ...overrides
})

describe('toJobs', () => {
  it('keeps known jobs and skips a type or status a newer core added', () => {
    const { jobs } = toJobs({
      jobs: [
        job({ id: 'known' }),
        job({ id: 'new-type', type: 'future-type' }),
        job({ id: 'new-status', status: 'paused' })
      ]
    })

    expect(jobs.map((kept) => kept.id)).toEqual(['known'])
  })

  it('converts runAt and createdAt to Date and keeps a null startedAt null', () => {
    const [converted] = toJobs({ jobs: [job({})] }).jobs

    expect(converted.runAt).toEqual(new Date('2026-05-05T10:00:00.000Z'))
    expect(converted.createdAt).toEqual(new Date('2026-05-05T09:59:00.000Z'))
    expect(converted.startedAt).toBeNull()
  })
})

describe('toListResponse', () => {
  it('omits duration, excerpt and snoozedUntil when the binding sends null', () => {
    const [item] = toListResponse({
      items: [listItem({ duration: null, excerpt: null, snoozedUntil: null })],
      total: 1,
      hasMore: false
    }).items

    expect(item).not.toHaveProperty('duration')
    expect(item).not.toHaveProperty('excerpt')
    expect(item).not.toHaveProperty('snoozedUntil')
  })

  it('keeps metadata only when it is an object', () => {
    const { items } = toListResponse({
      items: [
        listItem({ id: 'object', metadata: { reminderId: 'r-1' } }),
        listItem({ id: 'array', metadata: ['r-1'] }),
        listItem({ id: 'string', metadata: 'r-1' }),
        listItem({ id: 'null', metadata: null })
      ],
      total: 4,
      hasMore: false
    })

    expect(items[0].metadata).toEqual({ reminderId: 'r-1' })
    for (const item of items.slice(1)) expect(item).not.toHaveProperty('metadata')
  })
})

describe('toPattern', () => {
  it('reads an unknown trend as stable', () => {
    const view: CapturePatternView = {
      timeHeatmap: [],
      typeDistribution: [{ type: 'link', count: 1, percentage: 100, trend: 'sideways' }],
      topDomains: [],
      topTags: []
    }

    expect(toPattern(view).typeDistribution[0].trend).toBe('stable')
  })
})

describe('toFilingHistory', () => {
  it('reads an unknown filedAction as folder', () => {
    const { entries } = toFilingHistory({
      entries: [
        {
          id: 'item-1',
          itemId: 'item-1',
          itemType: 'link',
          itemTitle: 'Example',
          filedTo: 'projects',
          filedAction: 'teleport',
          filedAt: '2026-05-05T10:00:00.000Z',
          tags: []
        }
      ]
    })

    expect(entries[0].filedAction).toBe('folder')
  })
})

describe('toStats', () => {
  it('maps a null captureProcessRatio (a non-finite f64 over serde) to 0', () => {
    const view: InboxStatsView = {
      totalItems: 0,
      itemsByType: {},
      staleCount: 0,
      snoozedCount: 0,
      processedToday: 0,
      capturedToday: 0,
      avgTimeToProcess: 0,
      capturedThisWeek: 0,
      processedThisWeek: 0,
      captureProcessRatio: null,
      ageDistribution: { fresh: 0, aging: 0, stale: 0 },
      oldestItemDays: 0,
      currentStreak: 0
    }

    expect(toStats(view).captureProcessRatio).toBe(0)
  })
})
