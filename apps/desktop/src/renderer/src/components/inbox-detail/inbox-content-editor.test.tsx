import { render } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import type * as ReactModule from '@blocknote/react'
import type * as ShadcnModule from '@blocknote/shadcn'

vi.mock('next-themes', () => ({ useTheme: () => ({ resolvedTheme: 'light' }) }))
vi.mock('@blocknote/shadcn', async (importOriginal) => ({
  ...(await importOriginal<typeof ShadcnModule>()),
  BlockNoteView: () => null
}))
// A translator that tags every key with its namespace, so a placeholder that
// skips the translator shows up as its English literal.
vi.mock('@memry/i18n/renderer', () => ({
  useT: (ns: string) => ({ t: (key: string) => `${ns}:${key}` })
}))

const created = vi.hoisted(() => ({ options: null as Record<string, unknown> | null }))
vi.mock('@blocknote/react', async (importOriginal) => {
  const actual = await importOriginal<typeof ReactModule>()
  return {
    ...actual,
    useCreateBlockNote: ((...args: Parameters<typeof actual.useCreateBlockNote>) => {
      created.options = (args[0] ?? null) as Record<string, unknown> | null
      return actual.useCreateBlockNote(...args)
    }) as typeof actual.useCreateBlockNote
  }
})

import { InboxContentEditor } from './inbox-content-editor'

describe('InboxContentEditor', () => {
  it('takes the heading, list and to-do placeholders from the notes translations', () => {
    render(<InboxContentEditor initialContent={null} placeholder="Type here" />)

    expect(created.options?.placeholders).toEqual({
      default: 'Type here',
      heading: 'notes:editor.content.headingPlaceholder',
      bulletListItem: 'notes:editor.content.listPlaceholder',
      numberedListItem: 'notes:editor.content.listPlaceholder',
      checkListItem: 'notes:editor.content.todoPlaceholder'
    })
  })
})
