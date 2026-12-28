import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'

vi.mock('@memry/i18n/renderer', () => ({
  useT: () => ({ t: (key: string) => key.split('.').at(-1) ?? key })
}))

import { YoutubeEmbedBlockRender } from './youtube-embed-block'

const VIDEO_ID = 'dQw4w9WgXcQ'
const VIDEO_URL = `https://www.youtube.com/watch?v=${VIDEO_ID}`

describe('YoutubeEmbedBlockRender', () => {
  it('contains layout/style and uses an absolutely positioned thumbnail inside the aspect-video button', () => {
    const { container } = render(
      <YoutubeEmbedBlockRender block={{ props: { videoId: VIDEO_ID, videoUrl: VIDEO_URL } }} />
    )

    const wrapper = container.querySelector('.youtube-embed-block')
    expect(wrapper).not.toBeNull()
    expect(wrapper).toHaveAttribute('contenteditable', 'false')
    expect(wrapper).toHaveClass('w-full', 'min-w-0', '[contain:layout_style]')

    const button = screen.getByRole('button')
    expect(button).toHaveClass('relative', 'block', 'aspect-video', 'w-full')

    const img = screen.getByRole('img', { name: 'YouTube video' })
    expect(img).toHaveClass('absolute', 'inset-0', 'h-full', 'w-full', 'object-cover')
    expect(img).not.toHaveClass('size-full')
    expect(img).toHaveAttribute('loading', 'lazy')
    expect(img).toHaveAttribute('decoding', 'async')

    const link = screen.getByRole('link', { name: VIDEO_URL })
    expect(link).toHaveAttribute('href', VIDEO_URL)
    expect(link).toHaveAttribute('target', '_blank')
    expect(link).toHaveAttribute('rel', 'noopener noreferrer')
  })

  it('switches to the embedded iframe player when the preview button is clicked', async () => {
    const user = userEvent.setup()
    render(
      <YoutubeEmbedBlockRender block={{ props: { videoId: VIDEO_ID, videoUrl: VIDEO_URL } }} />
    )

    await user.click(screen.getByRole('button'))

    expect(screen.queryByRole('button')).toBeNull()
    const iframe = screen.getByTitle('YouTube video')
    expect(iframe.tagName).toBe('IFRAME')
    expect(iframe).toHaveClass('absolute', 'inset-0', 'h-full', 'w-full')
    expect(iframe.getAttribute('src')).toContain(VIDEO_ID)
    expect(iframe).toHaveAttribute('sandbox', 'allow-scripts allow-same-origin allow-presentation')
  })

  it('renders a fallback message when videoId is missing', () => {
    render(<YoutubeEmbedBlockRender block={{ props: { videoId: '', videoUrl: '' } }} />)

    expect(screen.getByText('noVideoUrl')).toBeInTheDocument()
    expect(screen.queryByRole('button')).toBeNull()
  })
})
