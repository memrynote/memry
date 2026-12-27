import { describe, expect, it } from 'vitest'

import { EMPTY_MODEL_OPTIONS, catalogFor } from './composer-models'
import { modelRowsFor, rowModelId } from './composer-model-rows'

const labels = (rows: ReturnType<typeof modelRowsFor>): string[] => rows.map((row) => row.label)
const options = (...ids: string[]) => ids.map((id) => ({ id, label: id }))

describe('modelRowsFor', () => {
  it('shows only the newest Codex release of each family', () => {
    const rows = modelRowsFor('codex_cli', catalogFor(EMPTY_MODEL_OPTIONS, 'codex_cli'), null)

    expect(labels(rows)).toEqual(['GPT-6.3-Astra', 'GPT-6.2-Sol', 'GPT-6.1 Terra', 'GPT-6-Luna'])
  })

  it('replaces a family member when a newer release appears, and shows a new family', () => {
    const rows = modelRowsFor(
      'codex_cli',
      options('gpt-6.10-astra', 'gpt-6.9-astra', 'gpt-6.2-sol', 'gpt-7-nova'),
      null
    )

    expect(labels(rows)).toEqual(['gpt-6.10-astra', 'gpt-6.2-sol', 'gpt-7-nova'])
  })

  it('lets a Claude alias replace every numbered release of its tier', () => {
    const rows = modelRowsFor(
      'claude_cli',
      options('opus', 'claude-opus-4-1', 'claude-haiku-4-5-20251001', 'claude-haiku-5'),
      null
    )

    expect(labels(rows)).toEqual(['opus', 'claude-haiku-5'])
  })

  it('folds the Antigravity effort variants into one row each', () => {
    const rows = modelRowsFor(
      'antigravity_cli',
      catalogFor(EMPTY_MODEL_OPTIONS, 'antigravity_cli'),
      null
    )

    expect(labels(rows)).toEqual([
      'Gemini Neon',
      'Gemini Carbon',
      'Gemini Helium',
      'Gemini Hydrogen',
      'Orchestrator (Neon)',
      'Orchestrator (Carbon)',
      'Claude Opus 5.5',
      'Claude Sonnet 5.5'
    ])
    expect(rows[0]?.tiers.map((tier) => tier.effort)).toEqual(['low', 'medium', 'high', 'xhigh'])
  })

  it('replaces an older Antigravity generation even when both share a label', () => {
    const rows = modelRowsFor(
      'antigravity_cli',
      [
        { id: 'gemini-4-neon-low', label: 'Gemini Neon (Low)' },
        { id: 'gemini-4-neon-high', label: 'Gemini Neon (High)' },
        { id: 'gemini-5-neon-low', label: 'Gemini Neon (Low)' },
        { id: 'gemini-5-neon-high', label: 'Gemini Neon (High)' }
      ],
      null
    )

    expect(rows.map((row) => row.id)).toEqual(['gemini-5-neon'])
  })

  it('keeps a row for a selected older or typed-in model', () => {
    const catalog = catalogFor(EMPTY_MODEL_OPTIONS, 'codex_cli')

    expect(labels(modelRowsFor('codex_cli', catalog, 'gpt-6-astra'))).toContain('GPT-6-Astra')
    expect(labels(modelRowsFor('codex_cli', catalog, 'gpt-custom'))).toContain('gpt-custom')
  })
})

describe('rowModelId', () => {
  it('keeps the current effort, then medium, then the lowest effort', () => {
    const [neon] = modelRowsFor(
      'antigravity_cli',
      catalogFor(EMPTY_MODEL_OPTIONS, 'antigravity_cli'),
      null
    )
    const [pro] = modelRowsFor(
      'antigravity_cli',
      [
        { id: 'gemini-3.1-pro-high', label: 'Gemini 3.1 Pro (High)' },
        { id: 'gemini-3.1-pro-low', label: 'Gemini 3.1 Pro (Low)' }
      ],
      null
    )
    if (!neon || !pro) throw new Error('expected a row')

    expect(rowModelId(neon, 'xhigh')).toBe('gemini-4-neon-xhigh')
    expect(rowModelId(neon, null)).toBe('gemini-4-neon-medium')
    expect(rowModelId(pro, 'xhigh')).toBe('gemini-3.1-pro-low')
  })
})
