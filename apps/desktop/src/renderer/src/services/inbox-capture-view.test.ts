import { describe, it, expect } from 'vitest'
import type { InboxItemView, LinkPreviewView, SnoozedItemView } from '../../../generated/bindings'
import {
  toActionResponse,
  toCaptureResponse,
  toInboxItem,
  toLinkPreview,
  toSnoozedItem
} from './inbox-capture-view'

const view: InboxItemView = {
  id: 'item-1',
  type: 'link',
  title: 'Example',
  content: 'body',
  createdAt: '2026-05-12T12:00:00.000Z',
  modifiedAt: '2026-05-13T12:00:00.000Z',
  filedAt: '2026-05-14T12:00:00.000Z',
  filedTo: 'notes/a.md',
  filedAction: 'folder',
  snoozedUntil: '2026-05-15T12:00:00.000Z',
  snoozeReason: 'later',
  viewedAt: '2026-05-16T12:00:00.000Z',
  archivedAt: null,
  processingStatus: 'processing',
  processingError: null,
  metadata: { url: 'https://example.com' },
  attachmentPath: 'attachments/a.png',
  attachmentUrl: 'memry-file://attachments/a.png',
  thumbnailPath: 'attachments/a.thumb.png',
  thumbnailUrl: 'memry-file://attachments/a.thumb.png',
  transcription: null,
  transcriptionStatus: 'failed',
  sourceUrl: 'https://example.com',
  sourceTitle: 'Example site',
  captureSource: 'browser-extension',
  tags: ['read'],
  isStale: true
}

describe('toInboxItem', () => {
  it("answers Electron's InboxItem keys with ISO strings as Dates", () => {
    expect(toInboxItem(view)).toStrictEqual({
      id: 'item-1',
      type: 'link',
      title: 'Example',
      content: 'body',
      createdAt: new Date('2026-05-12T12:00:00.000Z'),
      modifiedAt: new Date('2026-05-13T12:00:00.000Z'),
      filedAt: new Date('2026-05-14T12:00:00.000Z'),
      filedTo: 'notes/a.md',
      filedAction: 'folder',
      snoozedUntil: new Date('2026-05-15T12:00:00.000Z'),
      snoozeReason: 'later',
      viewedAt: new Date('2026-05-16T12:00:00.000Z'),
      processingStatus: 'processing',
      processingError: null,
      metadata: { url: 'https://example.com' },
      attachmentPath: 'attachments/a.png',
      attachmentUrl: 'memry-file://attachments/a.png',
      thumbnailPath: 'attachments/a.thumb.png',
      thumbnailUrl: 'memry-file://attachments/a.thumb.png',
      transcription: null,
      transcriptionStatus: 'failed',
      sourceUrl: 'https://example.com',
      sourceTitle: 'Example site',
      captureSource: 'browser-extension',
      tags: ['read'],
      isStale: true
    })
  })

  it('answers an unknown type as note and an unknown processing status as complete', () => {
    const item = toInboxItem({ ...view, type: 'hologram', processingStatus: 'queued' })

    expect(item.type).toBe('note')
    expect(item.processingStatus).toBe('complete')
  })

  it('answers unknown filing action, capture source and transcription status as null', () => {
    const item = toInboxItem({
      ...view,
      filedAction: 'shredded',
      captureSource: 'carrier-pigeon',
      transcriptionStatus: 'queued'
    })

    expect(item.filedAction).toBeNull()
    expect(item.captureSource).toBeNull()
    expect(item.transcriptionStatus).toBeNull()
  })

  it('answers a null ISO timestamp as a null date', () => {
    const item = toInboxItem({ ...view, filedAt: null, snoozedUntil: null, viewedAt: null })

    expect(item.filedAt).toBeNull()
    expect(item.snoozedUntil).toBeNull()
    expect(item.viewedAt).toBeNull()
  })

  it('parses an ISO timestamp with an offset to the same instant', () => {
    const item = toInboxItem({
      ...view,
      createdAt: '2026-05-12T15:00:00+03:00',
      filedAt: '2026-05-12T07:30:00-04:30'
    })

    expect(item.createdAt.getTime()).toBe(Date.UTC(2026, 4, 12, 12, 0, 0))
    expect(item.filedAt?.getTime()).toBe(Date.UTC(2026, 4, 12, 12, 0, 0))
  })

  it.each([
    ['an array', ['a', 'b']],
    ['a string', 'text'],
    ['a number', 7],
    ['a boolean', true],
    ['null', null]
  ])('answers %s metadata as null', (_label, metadata) => {
    expect(toInboxItem({ ...view, metadata }).metadata).toBeNull()
  })
})

describe('toCaptureResponse', () => {
  it('leaves out null error, duplicate and existingItem keys', () => {
    const answer = toCaptureResponse({
      success: true,
      item: view,
      error: null,
      duplicate: null,
      existingItem: null
    })

    expect(Object.keys(answer)).toStrictEqual(['success', 'item'])
    expect(answer.item).toStrictEqual(toInboxItem(view))
  })

  it('passes a null item through and keeps the keys that carry a value', () => {
    const existingItem = { id: 'item-0', title: 'Hello', createdAt: '2026-05-01T08:00:00.000Z' }

    expect(
      toCaptureResponse({
        success: false,
        item: null,
        error: 'Duplicate capture',
        duplicate: true,
        existingItem
      })
    ).toStrictEqual({
      success: false,
      item: null,
      error: 'Duplicate capture',
      duplicate: true,
      existingItem
    })
  })

  it('keeps a false duplicate flag', () => {
    expect(toCaptureResponse({ success: true, item: null, duplicate: false })).toStrictEqual({
      success: true,
      item: null,
      duplicate: false
    })
  })
})

describe('toSnoozedItem', () => {
  it("answers only Electron's SnoozedItem keys, with dates", () => {
    const snoozed: SnoozedItemView = {
      id: 'item-3',
      type: 'voice',
      title: 'Later',
      content: null,
      createdAt: '2026-05-01T08:00:00.000Z',
      snoozedUntil: '2026-05-12T15:00:00+03:00',
      snoozeReason: null,
      thumbnailUrl: null,
      sourceUrl: 'https://example.com',
      tags: []
    }

    expect(toSnoozedItem(snoozed)).toStrictEqual({
      id: 'item-3',
      type: 'voice',
      title: 'Later',
      content: null,
      createdAt: new Date('2026-05-01T08:00:00.000Z'),
      snoozedUntil: new Date('2026-05-12T12:00:00.000Z'),
      snoozeReason: null,
      thumbnailUrl: null,
      sourceUrl: 'https://example.com',
      tags: []
    })
  })
})

describe('toActionResponse', () => {
  it('leaves out a null or missing error', () => {
    expect(toActionResponse({ success: true, error: null })).toStrictEqual({ success: true })
    expect(toActionResponse({ success: true })).toStrictEqual({ success: true })
  })

  it('keeps an error that carries a value', () => {
    expect(toActionResponse({ success: false, error: 'Item not found' })).toStrictEqual({
      success: false,
      error: 'Item not found'
    })
  })
})

describe('toLinkPreview', () => {
  it('leaves out null optional keys', () => {
    const preview: LinkPreviewView = {
      title: 'Example',
      domain: 'example.com',
      favicon: null,
      image: null,
      description: null,
      siteName: null
    }

    expect(toLinkPreview(preview)).toStrictEqual({ title: 'Example', domain: 'example.com' })
  })

  it('keeps optional keys that carry a value', () => {
    const preview: LinkPreviewView = {
      title: 'Example',
      domain: 'example.com',
      favicon: 'https://example.com/favicon.ico',
      image: 'https://example.com/og.png',
      description: 'A page',
      siteName: 'Example'
    }

    expect(toLinkPreview(preview)).toStrictEqual({
      title: 'Example',
      domain: 'example.com',
      favicon: 'https://example.com/favicon.ico',
      image: 'https://example.com/og.png',
      description: 'A page',
      siteName: 'Example'
    })
  })
})
