import { render } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import type * as ReactModule from '@blocknote/react'

vi.mock('next-themes', () => ({ useTheme: () => ({ resolvedTheme: 'light' }) }))
vi.mock('@blocknote/shadcn', () => ({ BlockNoteView: () => null }))

// The translator tags every value, so a hardcoded English placeholder cannot
// pass for a translated one. Keys resolve against the real English bundle and
// throw when missing, so a mistyped key fails here.
vi.mock('@memry/i18n/renderer', async () => {
  const { EN_BUNDLE } = await import('@memry/i18n/locales/en-bundle')
  return {
    useT: (namespace: keyof typeof EN_BUNDLE) => ({
      t: (key: string) => {
        const value = key
          .split('.')
          .reduce<unknown>(
            (node, part) =>
              typeof node === 'object' && node !== null
                ? (node as Record<string, unknown>)[part]
                : undefined,
            EN_BUNDLE[namespace]
          )
        if (typeof value !== 'string') {
          throw new Error(`missing English translation for ${namespace}:${key}`)
        }
        return `[${namespace}] ${value}`
      }
    })
  }
})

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

import { TaskDescriptionEditor } from './task-description-editor'

describe('TaskDescriptionEditor', () => {
  it('takes its block placeholders from the notes translator', () => {
    render(<TaskDescriptionEditor initialContent={null} placeholder="Describe it" />)

    expect(created.options?.placeholders).toEqual({
      default: 'Describe it',
      heading: '[notes] Heading',
      bulletListItem: '[notes] List item',
      numberedListItem: '[notes] List item',
      checkListItem: '[notes] To-do item'
    })
  })
})
