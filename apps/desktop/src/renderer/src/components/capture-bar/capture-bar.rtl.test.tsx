/**
 * The quick-add ghost paints after the caret, at the inline end of the field.
 * The arrow that points at it accepts it: → in LTR, ← in RTL. The opposite
 * arrow moves the caret as usual and leaves the ghost alone.
 */

import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from 'vitest'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { I18nextProvider } from 'react-i18next'
import type { i18n as I18nInstance } from 'i18next'
import { createRendererI18n } from '@memry/i18n/renderer'
import { CaptureBar } from './capture-bar'
import type { Project } from '@/data/tasks-data'

const mocks = vi.hoisted(() => ({ listNotes: vi.fn(), getAllTagsWithCounts: vi.fn() }))

vi.mock('@/services/notes-service', () => ({ notesService: { list: mocks.listNotes } }))
vi.mock('@/services/tags-service', () => ({
  tagsService: { getAllWithCounts: mocks.getAllTagsWithCounts }
}))

const projects: Project[] = [
  {
    id: 'project-1',
    name: 'Personal',
    description: '',
    icon: 'folder',
    color: '#3B82F6',
    statuses: [],
    isDefault: false,
    isArchived: false,
    createdAt: new Date(0),
    taskCount: 0
  }
]

let i18nEn: I18nInstance

beforeAll(async () => {
  i18nEn = await createRendererI18n({ locale: 'en' })
})

beforeEach(() => {
  mocks.listNotes.mockResolvedValue({ notes: [] })
  mocks.getAllTagsWithCounts.mockResolvedValue({ tags: [] })
})

let dirSheet: HTMLStyleElement | null = null

afterEach(() => {
  document.documentElement.removeAttribute('dir')
  dirSheet?.remove()
  dirSheet = null
})

function setDirection(dir: 'ltr' | 'rtl'): void {
  document.documentElement.dir = dir
  // jsdom neither maps `dir` to `direction` nor inherits it, so state the
  // browser's cascade.
  dirSheet = document.createElement('style')
  dirSheet.textContent = `[dir='${dir}'], [dir='${dir}'] * { direction: ${dir}; }`
  document.head.append(dirSheet)
}

async function typeWithGhost(): Promise<HTMLTextAreaElement> {
  render(
    <I18nextProvider i18n={i18nEn}>
      <CaptureBar
        placeholder="Capture something…"
        ariaLabel="Capture field"
        quickAdd={{ projects }}
        onSubmit={vi.fn()}
      />
    </I18nextProvider>
  )
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the capture field is a textarea
  const field = screen.getByRole('textbox', { name: 'Capture field' }) as HTMLTextAreaElement
  await userEvent.type(field, 'Task +per')
  expect(screen.getByTestId('capture-bar-ghost')).toHaveTextContent('sonal')
  return field
}

describe('CaptureBar ghost accept key follows the visual direction', () => {
  it('LTR: ArrowRight accepts the ghost, ArrowLeft does not', async () => {
    setDirection('ltr')
    const field = await typeWithGhost()

    await userEvent.keyboard('{ArrowLeft}')
    expect(field).toHaveValue('Task +per')

    // The other arrow may have moved the caret off the end, which hides the ghost.
    await userEvent.keyboard('{End}')
    expect(screen.getByTestId('capture-bar-ghost')).toHaveTextContent('sonal')
    await userEvent.keyboard('{ArrowRight}')
    expect(field).toHaveValue('Task +Personal ')
  })

  it('RTL: ArrowLeft accepts the ghost, ArrowRight does not', async () => {
    setDirection('rtl')
    const field = await typeWithGhost()

    await userEvent.keyboard('{ArrowRight}')
    expect(field).toHaveValue('Task +per')

    // The other arrow may have moved the caret off the end, which hides the ghost.
    await userEvent.keyboard('{End}')
    expect(screen.getByTestId('capture-bar-ghost')).toHaveTextContent('sonal')
    await userEvent.keyboard('{ArrowLeft}')
    expect(field).toHaveValue('Task +Personal ')
  })
})
