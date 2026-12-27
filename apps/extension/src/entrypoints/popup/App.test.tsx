import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import type { ArticleCapture } from '@memry/article-extract'
import type { PopupMessage } from '@/lib/messages'
import App from './App'

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean | undefined
}

function makeDraft(overrides: Partial<ArticleCapture> = {}): ArticleCapture {
  return {
    url: 'https://example.com/article',
    mode: 'article',
    contentMarkdown: '<article><h1>Hello</h1><p>Initial body paragraph.</p></article>',
    excerpt: 'Initial body paragraph.',
    extractionStatus: 'full',
    properties: {
      title: 'Initial Title',
      source: 'https://example.com/article',
      author: 'Ada',
      created: '2026-04-12'
    },
    tags: ['reading'],
    ...overrides
  }
}

function setNativeValue(el: HTMLInputElement | HTMLTextAreaElement, value: string): void {
  const proto =
    el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
  const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set
  setter?.call(el, value)
}

function installBrowserMock(draft: ArticleCapture | null) {
  const sentMessages: PopupMessage[] = []
  const sendMessage = vi.fn(async (message: PopupMessage) => {
    sentMessages.push(message)
    switch (message.type) {
      case 'GET_STATUS':
        return { connection: 'ready', port: 7849, canPickFolder: true }
      case 'GET_TAGS':
        return ['reading', 'perf', 'work']
      case 'GET_FOLDERS':
        return { vaultId: 'v1', vaultName: 'Notes', folders: ['Inbox', 'Articles'] }
      case 'CAPTURE':
        return { ok: true, itemId: 'item-1', filedTo: message.capture.folder ?? null }
      default:
        return undefined
    }
  })

  const browserMock = {
    runtime: { sendMessage },
    tabs: {
      query: vi.fn(async () => [{ id: 1, url: draft?.url ?? 'https://example.com' }]),
      sendMessage: vi.fn(async () =>
        draft ? { ok: true, capture: draft } : { ok: false, error: 'no-content' }
      )
    },
    permissions: {
      contains: vi.fn(async () => true),
      request: vi.fn(async () => true)
    }
  }

  Object.defineProperty(globalThis, 'browser', {
    value: browserMock,
    configurable: true,
    writable: true
  })

  return { sentMessages, sendMessage }
}

describe('popup App', () => {
  let container: HTMLDivElement
  let root: Root | null = null

  beforeEach(() => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true
    Object.defineProperty(window, 'matchMedia', {
      value: vi.fn(() => ({ matches: false })),
      configurable: true,
      writable: true
    })
    container = document.createElement('div')
    document.body.appendChild(container)
    vi.spyOn(window, 'close').mockImplementation(() => {})
  })

  afterEach(async () => {
    if (root) {
      await act(async () => {
        root?.unmount()
      })
      root = null
    }
    container.remove()
    vi.restoreAllMocks()
  })

  test('parses draft HTML once across title, tag, property, and content keystrokes and keeps edits intact', async () => {
    const blocks = Array.from(
      { length: 200 },
      (_, i) => `<p>Block ${i}: realistic clipped content paragraph.</p>`
    ).join('\n')
    const draft = makeDraft({ contentMarkdown: `<article>${blocks}</article>` })
    const { sentMessages } = installBrowserMock(draft)
    const parseSpy = vi.spyOn(DOMParser.prototype, 'parseFromString')

    root = createRoot(container)
    await act(async () => {
      root?.render(<App />)
    })

    const titleEl = container.querySelector<HTMLTextAreaElement>('textarea[aria-label="Title"]')
    const contentEl = container.querySelector<HTMLTextAreaElement>('textarea[aria-label="Content"]')
    const sourceEl = container.querySelector<HTMLInputElement>('input[aria-label="source"]')
    const tagEl = container.querySelector<HTMLInputElement>('input[aria-label="Add tag"]')

    expect(titleEl).not.toBeNull()
    expect(contentEl).not.toBeNull()
    expect(sourceEl).not.toBeNull()
    expect(tagEl).not.toBeNull()
    expect(parseSpy).toHaveBeenCalledTimes(1)
    expect(contentEl?.value).toContain('Block 0: realistic clipped content paragraph.')

    // Type 20 keystrokes in title.
    for (let i = 1; i <= 20; i++) {
      await act(async () => {
        if (!titleEl) return
        setNativeValue(titleEl, `Initial Title ${i}`)
        titleEl.dispatchEvent(new Event('input', { bubbles: true }))
      })
    }

    // Add a tag.
    await act(async () => {
      if (!tagEl) return
      setNativeValue(tagEl, 'perf')
      tagEl.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await act(async () => {
      tagEl?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    })

    // Edit content textarea, then edit source property (must NOT remount/wipe content edits).
    await act(async () => {
      if (!contentEl) return
      setNativeValue(contentEl, 'User edited plain content')
      contentEl.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await act(async () => {
      if (!sourceEl) return
      setNativeValue(sourceEl, 'https://example.com/updated-source')
      sourceEl.dispatchEvent(new Event('input', { bubbles: true }))
    })

    expect(parseSpy).toHaveBeenCalledTimes(1)
    expect(contentEl?.value).toBe('User edited plain content')

    // Send capture and verify fresh status check + edited payload.
    const sendButton = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Send to memrynote')
    )
    expect(sendButton).toBeDefined()
    await act(async () => {
      sendButton?.click()
    })

    const statusCalls = sentMessages.filter((m) => m.type === 'GET_STATUS')
    expect(statusCalls).toEqual([{ type: 'GET_STATUS' }, { type: 'GET_STATUS', fresh: true }])

    const captureMsg = sentMessages.find(
      (m): m is Extract<PopupMessage, { type: 'CAPTURE' }> => m.type === 'CAPTURE'
    )
    expect(captureMsg?.capture).toMatchObject({
      properties: {
        title: 'Initial Title 20',
        source: 'https://example.com/updated-source'
      },
      tags: ['reading', 'perf'],
      contentMarkdown: 'User edited plain content'
    })
  })

  test('preserves original rich HTML when content textarea is untouched and skips DOMParser on empty content', async () => {
    const richHtml = '<h1>Title</h1><p>Keep <strong>rich</strong> markup</p>'
    const { sentMessages } = installBrowserMock(makeDraft({ contentMarkdown: richHtml }))
    const parseSpy = vi.spyOn(DOMParser.prototype, 'parseFromString')

    root = createRoot(container)
    await act(async () => {
      root?.render(<App />)
    })

    const contentEl = container.querySelector<HTMLTextAreaElement>('textarea[aria-label="Content"]')
    expect(contentEl?.value).toBe('TitleKeep rich markup')
    expect(parseSpy).toHaveBeenCalledTimes(1)

    const sendButton = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Send to memrynote')
    )
    await act(async () => {
      sendButton?.click()
    })

    const captureMsg = sentMessages.find(
      (m): m is Extract<PopupMessage, { type: 'CAPTURE' }> => m.type === 'CAPTURE'
    )
    expect(captureMsg?.capture.contentMarkdown).toBe(richHtml)

    // Unmount and render a whitespace-only draft: no stale text and 0 DOMParser calls.
    await act(async () => {
      root?.unmount()
    })
    parseSpy.mockClear()
    installBrowserMock(makeDraft({ mode: 'pdf', contentMarkdown: '   \n\t  ' }))
    root = createRoot(container)
    await act(async () => {
      root?.render(<App />)
    })

    expect(container.querySelector('textarea[aria-label="Content"]')).toBeNull()
    expect(parseSpy).not.toHaveBeenCalled()
  })
})
