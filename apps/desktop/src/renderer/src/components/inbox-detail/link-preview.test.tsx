import { describe, it, expect, afterEach } from 'vitest'
import { render } from '@testing-library/react'
import { LinkPreview } from './link-preview'
import type { InboxItemListItem } from '@/types'

const linkItem = (overrides: Partial<InboxItemListItem>): InboxItemListItem => ({
  id: 'l1',
  type: 'link',
  title: 'Article',
  content: null,
  createdAt: new Date(),
  thumbnailUrl: null,
  sourceUrl: 'https://example.com/article',
  tags: [],
  isStale: false,
  processingStatus: 'complete',
  ...overrides
})

const heroSrc = (container: HTMLElement): string | null | undefined =>
  container.querySelector('img')?.getAttribute('src')

describe('LinkPreview hero image', () => {
  afterEach(() => {
    document.documentElement.removeAttribute('data-platform')
  })

  it('loads a vault thumbnail through the https form on Windows, where WebView2 cannot load the scheme', () => {
    document.documentElement.setAttribute('data-platform', 'win32')
    const { container } = render(
      <LinkPreview
        item={linkItem({
          thumbnailUrl: 'memry-file://local/C:/vault/attachments/inbox/l1/hero.jpg'
        })}
      />
    )

    expect(heroSrc(container)).toBe(
      'https://memry-file.localhost/local/C:/vault/attachments/inbox/l1/hero.jpg'
    )
  })

  it('leaves an external hero image unchanged on Windows', () => {
    document.documentElement.setAttribute('data-platform', 'win32')
    const { container } = render(
      <LinkPreview item={linkItem({ thumbnailUrl: 'https://cdn.example.com/hero.jpg' })} />
    )

    expect(heroSrc(container)).toBe('https://cdn.example.com/hero.jpg')
  })
})
