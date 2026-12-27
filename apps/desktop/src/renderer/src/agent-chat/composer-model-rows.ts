import type { AgentBackendModelOption, AgentCliBackendId } from '@memry/contracts/ipc-agent'

export type ModelTierEffort = 'low' | 'medium' | 'high' | 'xhigh'

const TIER_ORDER: readonly ModelTierEffort[] = ['low', 'medium', 'high', 'xhigh']
const TIERED_ID = /^(.+)-(low|medium|high|xhigh)$/
const TIERED_LABEL = /^(.+) \((?:low|medium|high|xhigh)\)$/i

export interface ModelTier {
  id: string
  effort: ModelTierEffort
}

/** One row of the model picker. `tiers` is empty unless the ids carry the reasoning effort. */
export interface ModelRow {
  id: string
  label: string
  tiers: ModelTier[]
}

type FoldedRow = ModelRow & { stem: string }

const isTierEffort = (value: string | undefined): value is ModelTierEffort =>
  TIER_ORDER.some((effort) => effort === value)

export const rowHasModel = (row: ModelRow, modelId: string): boolean =>
  row.id === modelId || row.tiers.some((tier) => tier.id === modelId)

/** The model id to send when `row` is picked: the same effort as before when the row has it. */
export function rowModelId(row: ModelRow, effort: ModelTierEffort | null): string {
  const tier =
    row.tiers.find((candidate) => candidate.effort === effort) ??
    row.tiers.find((candidate) => candidate.effort === 'medium') ??
    row.tiers[0]
  return tier?.id ?? row.id
}

/**
 * Antigravity lists one model per reasoning effort (`gemini-4-neon-low`, `gemini-4-neon-high`).
 * They become one row whose tiers feed the effort slider. A model with a single effort keeps the
 * CLI's own label, because there is nothing to choose.
 */
function foldTiers(models: readonly AgentBackendModelOption[]): FoldedRow[] {
  const groups = new Map<string, { label: string; tiers: ModelTier[]; first: FoldedRow }>()
  for (const { id, label } of models) {
    const [, stem, effort] = TIERED_ID.exec(id) ?? []
    const baseLabel = TIERED_LABEL.exec(label)?.[1]
    const tiered = stem && baseLabel && isTierEffort(effort) ? { stem, baseLabel, effort } : null
    const key = tiered?.stem ?? id
    const group = groups.get(key) ?? {
      label: tiered?.baseLabel ?? label,
      tiers: [],
      first: { id, label, tiers: [], stem: key }
    }
    if (tiered) group.tiers.push({ id, effort: tiered.effort })
    groups.set(key, group)
  }
  return [...groups].map(([stem, { label, tiers, first }]) =>
    tiers.length > 1
      ? {
          id: stem,
          label,
          stem,
          tiers: tiers.toSorted(
            (left, right) => TIER_ORDER.indexOf(left.effort) - TIER_ORDER.indexOf(right.effort)
          )
        }
      : first
  )
}

interface Release {
  family: string
  /** Null when the id names no version, so nothing says whether it is older. */
  version: number[] | null
}

const isNumeric = (token: string): boolean => /^\d+(?:\.\d+)*$/.test(token)

/** Splits `gpt-6.3-astra` into the family `gpt-astra` and the version `[6, 3]`. */
function releaseOf(backend: AgentCliBackendId, stem: string): Release {
  const name = backend === 'claude_cli' ? stem.replace(/^claude-/, '') : stem
  const tokens = name.toLowerCase().split('-')
  // `20251001` is a build date, not a minor version.
  const version = tokens
    .filter((token) => isNumeric(token) && !/^\d{6,}$/.test(token))
    .flatMap((token) => token.split('.').map(Number))
  return {
    family: tokens.filter((token) => !isNumeric(token)).join('-'),
    version: version.length > 0 ? version : null
  }
}

function compareVersions(left: readonly number[], right: readonly number[]): number {
  for (let index = 0; index < Math.max(left.length, right.length); index += 1) {
    const difference = (left[index] ?? 0) - (right[index] ?? 0)
    if (difference !== 0) return difference
  }
  return 0
}

/**
 * Drops every row that a newer release of its own family replaces. Claude's bare aliases (`opus`)
 * always mean the latest release, so they replace every numbered one. A row whose family or
 * version cannot be read stays, so a model we do not recognise is never hidden.
 */
function newestOnly(backend: AgentCliBackendId, rows: readonly FoldedRow[]): FoldedRow[] {
  const releases = rows.map((row) => ({ row, ...releaseOf(backend, row.stem) }))
  return releases
    .filter(({ family, version }) => {
      if (version === null) return true
      return !releases.some(
        (other) =>
          other.family === family &&
          (other.version === null
            ? backend === 'claude_cli'
            : compareVersions(other.version, version) > 0)
      )
    })
    .map(({ row }) => row)
}

/**
 * The rows the picker shows for a CLI backend. `selectedId` always has a row, even when a newer
 * release replaced it or it was typed in, so the picker never shows nothing selected.
 */
export function modelRowsFor(
  backend: AgentCliBackendId,
  catalog: readonly AgentBackendModelOption[],
  selectedId: string | null
): ModelRow[] {
  const all =
    backend === 'antigravity_cli'
      ? foldTiers(catalog)
      : catalog.map(({ id, label }) => ({ id, label, tiers: [], stem: id }))
  const rows: ModelRow[] = newestOnly(backend, all)
  if (selectedId === null || rows.some((row) => rowHasModel(row, selectedId))) return rows
  const selected = all.find((row) => rowHasModel(row, selectedId))
  return [...rows, selected ?? { id: selectedId, label: selectedId, tiers: [] }]
}
