import { render, renderHook, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { DEFAULT_IMPORT_ICON } from '@/lib/import-catalog'
import { commands, type ImporterMeta } from '../../../generated/bindings'

vi.mock('@/hooks/use-readwise-status', () => ({
  useReadwiseStatus: () => ({ status: null, refresh: () => {} })
}))

import { ImportSettings } from '@/pages/settings/import-section'
import { useImporters } from './use-importers'

const markdown: ImporterMeta = {
  id: 'markdown',
  name: 'Markdown',
  descriptionKey: 'import.sources.markdown',
  fileSpec: { label: 'Markdown files', extensions: ['md', 'markdown'], allowMultiple: true },
  supportsPreview: false,
  accountBased: false
}

describe('useImporters', () => {
  beforeEach(() => {
    vi.mocked(commands.importList).mockResolvedValue([markdown])
    // Electron's `window.api.import.list` is not ported: the catalog comes from `import_list`.
    delete (window.api as unknown as Record<string, unknown>).import
  })

  it('lists the importers import_list answers, with their icons', async () => {
    const { result } = renderHook(() => useImporters())

    await waitFor(() => expect(result.current.isLoading).toBe(false))
    expect(result.current.importers).toEqual([{ ...markdown, icon: DEFAULT_IMPORT_ICON }])
  })

  it('renders Settings > Import from the bindings', async () => {
    render(
      <QueryClientProvider client={new QueryClient()}>
        <ImportSettings />
      </QueryClientProvider>
    )

    expect(await screen.findByTestId('import-source-markdown')).toHaveTextContent('Markdown')
    expect(commands.importList).toHaveBeenCalledTimes(1)
  })
})
