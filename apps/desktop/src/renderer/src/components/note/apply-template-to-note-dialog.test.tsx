import { commands, type NoteView } from '../../../../generated/bindings'
import { describe, it, expect, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { toast } from 'sonner'
import { registerPendingSave, unregisterPendingSave } from '@/lib/save-registry'
import { ApplyTemplateToNoteDialog } from './apply-template-to-note-dialog'

const get = vi.mocked(commands.notesGet)
const applyTemplate = vi.mocked(commands.notesApplyTemplate)
function note(content: string): NoteView {
  return {
    id: 'n1',
    title: 'Draft',
    path: 'Draft.md',
    content,
    created: 0,
    modified: 0,
    tags: [],
    headerTags: [],
    aliases: [],
    frontmatter: {},
    emoji: null,
    iconColor: null,
    localOnly: false,
    wordCount: 0,
    properties: {},
    sizeClass: 'note',
    largeFile: null,
    contentOmitted: false
  }
}

vi.mock('@/hooks/use-templates', () => ({
  useTemplates: () => ({
    templates: [{ id: 'blank', name: 'Blank Note', description: '', icon: '📄', isBuiltIn: true }],
    isLoading: false
  })
}))
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }))

describe('ApplyTemplateToNoteDialog', () => {
  it('empty note: applies full mode without confirmation', async () => {
    get.mockResolvedValue(note('   '))
    applyTemplate.mockResolvedValue(note(''))
    const onClose = vi.fn()
    const user = userEvent.setup()

    render(<ApplyTemplateToNoteDialog noteId="n1" isOpen onClose={onClose} />)
    // 'blank' is the default selection; click the Apply primary button
    await user.click(screen.getByText('Apply Template'))

    expect(applyTemplate).toHaveBeenCalledWith({ noteId: 'n1', templateId: 'blank', mode: 'full' })
  })

  it('non-empty note: shows confirm, then applies chosen mode', async () => {
    get.mockResolvedValue(note('# Existing content'))
    applyTemplate.mockResolvedValue(note(''))
    const user = userEvent.setup()

    render(<ApplyTemplateToNoteDialog noteId="n1" isOpen onClose={vi.fn()} />)
    await user.click(screen.getByText('Apply Template'))
    // confirm dialog appears
    await user.click(await screen.findByText('Replace content only'))

    expect(applyTemplate).toHaveBeenCalledWith({ noteId: 'n1', templateId: 'blank', mode: 'body' })
  })

  it('saves typing not saved yet before it reads the note and applies', async () => {
    const order: string[] = []
    registerPendingSave('note-page:n1', () => {
      order.push('flush')
    })
    get.mockImplementation(async () => {
      order.push('get')
      return note('')
    })
    applyTemplate.mockImplementation(async () => {
      order.push('apply')
      return note('')
    })
    const user = userEvent.setup()

    render(<ApplyTemplateToNoteDialog noteId="n1" isOpen onClose={vi.fn()} />)
    await user.click(screen.getByText('Apply Template'))

    expect(order).toEqual(['flush', 'get', 'apply'])
    unregisterPendingSave('note-page:n1')
  })

  it('a failed note read shows an error toast and closes without applying', async () => {
    get.mockRejectedValue(new Error('note read failed'))
    const onClose = vi.fn()
    const user = userEvent.setup()

    render(<ApplyTemplateToNoteDialog noteId="n1" isOpen onClose={onClose} />)
    await user.click(screen.getByText('Apply Template'))

    await vi.waitFor(() => expect(onClose).toHaveBeenCalled())
    expect(toast.error).toHaveBeenCalledWith('note read failed')
    expect(applyTemplate).not.toHaveBeenCalled()
  })
})
