import { render } from '@testing-library/react'
// oxlint-disable-next-line import/no-named-as-default -- graphology's typings declare Graph only as the default export; the named runtime export has no types
import Graph from 'graphology'
import { describe, expect, it, vi } from 'vitest'

import { GraphTooltip } from './graph-tooltip'

vi.mock('@memry/i18n/renderer', () => ({
  useT: () => ({ t: (key: string) => key })
}))

describe('GraphTooltip', () => {
  // A project node carries the project's stored icon, and a new project gets the
  // legacy lucide name "Folder" (`createDefaultProject`).
  it("draws a project node's legacy icon name as a glyph, not as literal text", () => {
    const graph = new Graph()
    graph.addNode('project-1', {
      label: 'Roadmap',
      nodeType: 'project',
      tags: [],
      connectionCount: 1,
      emoji: 'Folder',
      isUnresolved: false
    })

    const { container } = render(<GraphTooltip nodeId="project-1" graph={graph} x={0} y={0} />)

    expect(container.textContent).not.toContain('Folder')
    expect(container.querySelector('svg')).toBeInTheDocument()
  })

  it("renders a note node's icon badge with its saved iconColor", () => {
    const graph = new Graph()
    graph.addNode('note-1', {
      label: 'Launch Plan',
      nodeType: 'note',
      tags: [],
      connectionCount: 2,
      emoji: '🚀',
      iconColor: 'orange',
      isUnresolved: false
    })

    const { container } = render(<GraphTooltip nodeId="note-1" graph={graph} x={0} y={0} />)
    const badge = container.querySelector('[data-icon-badge]')

    expect(badge).toBeInTheDocument()
    expect(badge).toHaveAttribute('data-icon-color', 'orange')
  })
})
