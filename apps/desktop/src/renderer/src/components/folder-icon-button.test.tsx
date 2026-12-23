import { describe, it, expect, vi } from 'vitest'
import { render } from '@testing-library/react'
import { FolderIconButton } from './folder-icon-button'

vi.mock('@/lib/custom-icons-store', () => ({
  useCustomIcon: (id: string) =>
    id === 'known'
      ? {
          id: 'known',
          name: 'Rocket',
          url: 'memry-file:///icons/known.png',
          createdAt: '2026-01-01T00:00:00.000Z'
        }
      : undefined
}))

describe('FolderIconButton custom icons', () => {
  // The picker button renders custom folder icons inside the tinted rounded-square
  // badge so emojis, library icons, and uploaded images share the same 20px container.
  it('renders a URL-backed folder icon inside the tinted badge', () => {
    const { container } = render(
      <FolderIconButton
        icon="custom:known"
        iconColor="orange"
        isExpanded={false}
        onIconChange={vi.fn()}
      />
    )

    const badge = container.querySelector('[data-icon-badge]') as HTMLElement | null
    expect(badge).not.toBeNull()
    expect(badge?.getAttribute('data-icon-color')).toBe('orange')
    const img = container.querySelector('img')
    expect(img?.className).toContain('h-[72%] w-[72%]')
    expect(img?.className).toContain('object-contain')
    expect(img?.getAttribute('alt')).toBe('Rocket')
    expect(img?.closest('button')?.className).toContain('h-5 w-5')
  })

  it('keeps the same box when the icon is missing from the library', () => {
    const { container } = render(
      <FolderIconButton icon="custom:deleted-on-a-peer" isExpanded={false} onIconChange={vi.fn()} />
    )

    expect(container.querySelector('img')).toBeNull()
    const badge = container.querySelector('[data-icon-badge]')
    expect(badge?.getAttribute('data-icon-color')).toBe('default')
    const placeholder = badge?.querySelector(':scope > span > span')
    expect(placeholder?.className).toBe('h-[72%] w-[72%]')
  })

  it('falls back to the built-in folder glyph when the folder has no icon', () => {
    const { container } = render(
      <FolderIconButton icon={null} isExpanded={false} onIconChange={vi.fn()} />
    )

    expect(container.querySelector('img')).toBeNull()
    expect(container.querySelector('[data-icon-badge]')).toBeNull()
    expect(container.querySelector('svg')).not.toBeNull()
  })
})
