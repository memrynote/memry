import { type ReactNode, type RefObject, useRef, useState } from 'react'
import * as RadioGroupPrimitive from '@radix-ui/react-radio-group'
import * as SliderPrimitive from '@radix-ui/react-slider'

import { useT } from '@memry/i18n/renderer'
import { localeDirection } from '@memry/i18n/shared/direction'

import { Popover, PopoverAnchor, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { Check, ChevronDown, Plus, RefreshCw, Search, X } from '@/lib/icons'
import { cn } from '@/lib/utils'

import type { AgentProvider } from './agent-model-preference'
import { COMPOSER_PANEL_GAP } from './composer-add-menu'
import { type ModelRow, rowHasModel } from './composer-model-rows'
import type { EffortControl } from './composer-reasoning'

export interface PickerProvider {
  id: AgentProvider
  label: string
  rows: ModelRow[]
  /** The row that sends no model id, so the CLI uses its own setting. Null for the local endpoint. */
  defaultLabel: string | null
}

/** Everything the picker shows and changes. `useComposerModel` owns it. */
export interface ModelPickerState {
  ariaLabel: string
  modelLabel: string
  providerReady: boolean
  /** Only the providers that can be used now. */
  providers: PickerProvider[]
  selectedProvider: AgentProvider
  selectedModel: string | null
  effort: EffortControl | null
  /** What the `+` tab says, or null once every provider is connected. */
  addProviderLabel: string | null
  /** The only row when no provider can be used. */
  setupLabel: string
  refreshing: boolean
  onOpenChange: (open: boolean) => void
  onSelectProvider: (provider: AgentProvider) => void
  onSelectRow: (provider: AgentProvider, row: ModelRow | null) => void
  onSelectCustomModel: (provider: AgentProvider, modelId: string) => void
  onRefresh: () => void
}

interface ComposerModelPickerProps extends ModelPickerState {
  /** The picker opens above this box, so it never covers the draft. */
  boxRef: RefObject<HTMLDivElement | null>
  onOpenProviderSettings: () => void
}

/** A row of the model list, already bound to what picking it does. */
interface Choice {
  key: string
  label: string
  detail?: string
  pick: () => void
}

const iconButtonClass =
  'inline-flex size-7 shrink-0 items-center justify-center rounded-[7px] text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring disabled:opacity-50'
const rowClass =
  'flex h-8 w-full shrink-0 items-center gap-2.5 rounded-md px-2 text-start text-[13px] text-foreground outline-none transition-colors hover:bg-accent focus-visible:bg-accent'

const rowKey = (provider: AgentProvider, rowId: string | null): string =>
  `${provider}:${rowId ?? ''}`

function matches(query: string, row: ModelRow): boolean {
  return [row.label, row.id, ...row.tiers.map((tier) => tier.id)].some((text) =>
    text.toLowerCase().includes(query)
  )
}

function IconButton({
  label,
  disabled,
  onClick,
  children
}: {
  label: string
  disabled?: boolean
  onClick: () => void
  children: ReactNode
}): React.JSX.Element {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      disabled={disabled}
      onClick={onClick}
      className={iconButtonClass}
    >
      {children}
    </button>
  )
}

function EffortSlider({
  control,
  dir
}: {
  control: EffortControl
  dir: 'ltr' | 'rtl'
}): React.JSX.Element {
  const { t } = useT('common')
  const { labelKeys, index, onChange } = control
  const last = labelKeys.length - 1
  const label = t(labelKeys[index] ?? '')
  return (
    <div className="flex shrink-0 flex-col gap-2 border-t border-border px-2 pb-1.5 pt-3">
      <div className="flex items-center justify-between text-[13px] leading-[18px]">
        <span className="text-muted-foreground">{t('agentChat.composer.settings.effort')}</span>
        <span className="font-medium text-foreground">{label}</span>
      </div>
      <SliderPrimitive.Root
        dir={dir}
        min={0}
        max={last}
        step={1}
        value={[index]}
        onValueChange={([next]) => {
          if (next !== undefined) onChange(next)
        }}
        className="relative flex h-[22px] w-full cursor-pointer touch-none select-none items-center"
      >
        <SliderPrimitive.Track className="relative h-1.5 w-full overflow-hidden rounded-full bg-foreground/10">
          <SliderPrimitive.Range className="absolute h-full bg-tint" />
          {labelKeys.map((key, stop) => (
            <span
              key={key}
              aria-hidden="true"
              // Radix keeps the 18px thumb inside the track, so the stops use the same inset.
              style={{ insetInlineStart: `calc(7.5px + (100% - 18px) * ${stop / last})` }}
              className={cn(
                'absolute top-1/2 size-[3px] -translate-y-1/2 rounded-full',
                stop < index ? 'bg-white' : 'bg-foreground/30'
              )}
            />
          ))}
        </SliderPrimitive.Track>
        <SliderPrimitive.Thumb
          aria-label={t('agentChat.composer.settings.effort')}
          aria-valuetext={label}
          className="block size-[18px] rounded-full border-[1.5px] border-foreground bg-background outline-none focus-visible:ring-2 focus-visible:ring-foreground/40"
        />
      </SliderPrimitive.Root>
    </div>
  )
}

export function ComposerModelPicker(props: ComposerModelPickerProps): React.JSX.Element {
  const { t, i18n } = useT('common')
  // Radix reads neither `<html dir>` nor the locale, so each control is told the direction.
  const dir = localeDirection(i18n.language)
  const { providers, selectedProvider, selectedModel } = props
  const [open, setOpen] = useState(false)
  /** Null while the provider tabs show; a string, even an empty one, while the search box does. */
  const [query, setQuery] = useState<string | null>(null)
  const contentRef = useRef<HTMLDivElement>(null)

  const handleOpenChange = (nextOpen: boolean): void => {
    setOpen(nextOpen)
    if (nextOpen) setQuery(null)
    props.onOpenChange(nextOpen)
  }
  /** Back to the tabs. Focus moves off the search box first, or it would fall out of the picker. */
  const closeSearch = (): void => {
    if (query === null) return
    contentRef.current?.focus()
    setQuery(null)
  }
  const openSettings = (): void => {
    handleOpenChange(false)
    props.onOpenProviderSettings()
  }

  // Undefined when the saved provider is not connected any more. The first one's models show then,
  // with no tab selected, so picking that tab still switches to it.
  const selected = providers.find((provider) => provider.id === selectedProvider)
  const shown = selected ?? providers[0]
  const effort = selected ? props.effort : null
  const selectedRow = selected?.rows.find(
    (row) => selectedModel !== null && rowHasModel(row, selectedModel)
  )
  const effortLabel = effort ? t(effort.labelKeys[effort.index] ?? '') : null

  const choicesOf = (provider: PickerProvider): Choice[] => [
    ...provider.rows.map((row) => ({
      key: rowKey(provider.id, row.id),
      label: row.label,
      pick: () => props.onSelectRow(provider.id, row)
    })),
    ...(provider.defaultLabel === null
      ? []
      : [
          {
            key: rowKey(provider.id, null),
            label: provider.defaultLabel,
            pick: () => props.onSelectRow(provider.id, null)
          }
        ])
  ]
  const searchChoices = (text: string): Choice[] => {
    const needle = text.trim().toLowerCase()
    const found = providers.flatMap((provider) =>
      provider.rows
        .filter((row) => matches(needle, row))
        .map((row) => ({
          key: rowKey(provider.id, row.id),
          label: row.label,
          detail: provider.label,
          pick: () => props.onSelectRow(provider.id, row)
        }))
    )
    const custom =
      shown && shown.defaultLabel !== null
        ? shown
        : providers.find((provider) => provider.defaultLabel !== null)
    if (found.length > 0 || !needle || !custom) return found
    return [
      {
        key: 'custom',
        label: t('agentChat.composer.models.useCustom', { query: text.trim() }),
        detail: custom.label,
        pick: () => props.onSelectCustomModel(custom.id, text.trim())
      }
    ]
  }
  const choices = query !== null ? searchChoices(query) : shown ? choicesOf(shown) : []
  const pick = (choice: Choice | undefined): void => {
    if (!choice) return
    choice.pick()
    closeSearch()
  }
  const emptyLabel = !shown
    ? props.setupLabel
    : query === null && shown.rows.length === 0 && shown.defaultLabel === null
      ? t('agentChat.composer.models.localEmpty')
      : null

  return (
    <Popover open={open} onOpenChange={handleOpenChange}>
      <PopoverTrigger asChild>
        <button
          type="button"
          aria-label={props.ariaLabel}
          data-testid="agent-model-trigger"
          className="inline-flex h-7 min-w-0 items-center gap-1.5 rounded-[7px] ps-2 pe-1.5 text-[13px] leading-[18px] transition-colors hover:bg-accent focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring data-[state=open]:bg-accent"
        >
          <span
            className={cn(
              'truncate font-medium',
              props.providerReady ? 'text-foreground' : 'text-muted-foreground'
            )}
          >
            {props.providerReady ? props.modelLabel : t('agentChat.composer.chooseModel')}
          </span>
          {props.providerReady && effortLabel && (
            <span className="shrink-0 text-muted-foreground">{effortLabel}</span>
          )}
          <ChevronDown className="size-3 shrink-0 text-muted-foreground" aria-hidden="true" />
        </button>
      </PopoverTrigger>
      {/* After the trigger on purpose: Radix first registers the trigger as the anchor and the last
          one registered wins, so an earlier anchor leaves the picker in the window's corner. */}
      {/* oxlint-disable-next-line typescript/no-unsafe-type-assertion -- Radix types virtualRef as a non-null ref; the box is mounted whenever the picker can open */}
      <PopoverAnchor virtualRef={props.boxRef as RefObject<HTMLDivElement>} />
      <PopoverContent
        ref={contentRef}
        side="top"
        align="end"
        sideOffset={COMPOSER_PANEL_GAP}
        aria-label={t('agentChat.composer.models.label')}
        data-testid="agent-model-picker"
        onEscapeKeyDown={(event) => {
          // Escape leaves the search first; a second one closes the picker.
          if (query === null) return
          event.preventDefault()
          closeSearch()
        }}
        className="flex w-[300px] max-w-[var(--radix-popover-content-available-width)] flex-col rounded-xl p-1.5 shadow-[var(--shadow-card-hover)]"
      >
        <div className="flex h-[34px] items-center gap-0.5 pb-1.5">
          {query === null ? (
            <>
              <Tabs
                className="min-w-0"
                dir={dir}
                // A tab switches the provider, so focus alone, which the opening picker gives it,
                // must not pick one.
                activationMode="manual"
                value={selected?.id ?? ''}
                onValueChange={(value) => {
                  const provider = providers.find((candidate) => candidate.id === value)
                  if (provider) props.onSelectProvider(provider.id)
                }}
              >
                <TabsList
                  aria-label={t('agentChat.composer.models.label')}
                  className="flex h-7 justify-start gap-0.5 rounded-none bg-transparent p-0"
                >
                  {providers.map((provider) => (
                    <TabsTrigger
                      key={provider.id}
                      value={provider.id}
                      aria-controls={undefined}
                      className="h-7 rounded-[7px] px-2 py-0 text-[13px] hover:text-foreground focus-visible:ring-1 focus-visible:ring-ring data-[state=active]:bg-surface-active data-[state=active]:shadow-none"
                    >
                      {provider.label}
                    </TabsTrigger>
                  ))}
                </TabsList>
              </Tabs>
              {props.addProviderLabel !== null && (
                <IconButton label={props.addProviderLabel} onClick={openSettings}>
                  <Plus className="size-3.5" aria-hidden="true" />
                </IconButton>
              )}
              <span className="flex-1" />
              <IconButton
                label={t('agentChat.composer.models.search')}
                onClick={() => setQuery('')}
              >
                <Search className="size-3.5" aria-hidden="true" />
              </IconButton>
            </>
          ) : (
            <>
              <Search className="mx-2 size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
              <input
                // oxlint-disable-next-line jsx-a11y/no-autofocus -- the box replaces the button the user just pressed
                autoFocus
                value={query}
                aria-label={t('agentChat.composer.models.search')}
                placeholder={t('agentChat.composer.models.search')}
                onChange={(event) => setQuery(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key !== 'Enter') return
                  event.preventDefault()
                  pick(choices[0])
                }}
                className="h-7 min-w-0 flex-1 bg-transparent text-[13px] text-foreground outline-none placeholder:text-muted-foreground"
              />
              <IconButton
                label={t('agentChat.composer.models.refresh')}
                disabled={props.refreshing}
                onClick={props.onRefresh}
              >
                <RefreshCw
                  className={cn(
                    'size-3.5',
                    props.refreshing && 'animate-spin motion-reduce:animate-none'
                  )}
                  aria-hidden="true"
                />
              </IconButton>
              <IconButton label={t('button.close')} onClick={closeSearch}>
                <X className="size-3.5" aria-hidden="true" />
              </IconButton>
            </>
          )}
        </div>
        {/* A fixed height, so the tabs stay under the pointer whatever the list length and whether
            the model has an effort. Above the slider it fits five rows and the top of a sixth,
            which shows that a longer list scrolls. */}
        <div className="flex h-[241px] flex-col">
          <RadioGroupPrimitive.Root
            dir={dir}
            aria-label={t('agentChat.composer.models.label')}
            value={rowKey(selectedProvider, selectedRow?.id ?? null)}
            onValueChange={(key) => pick(choices.find((choice) => choice.key === key))}
            className="scrollbar-none flex min-h-0 flex-1 flex-col overflow-y-auto"
          >
            {emptyLabel !== null && (
              <button
                type="button"
                onClick={openSettings}
                className={cn(rowClass, 'text-muted-foreground')}
              >
                {emptyLabel}
              </button>
            )}
            {choices.map((choice) => (
              <RadioGroupPrimitive.Item
                key={choice.key}
                value={choice.key}
                className={cn(rowClass, 'data-[state=checked]:font-medium')}
              >
                <span className="min-w-0 flex-1 truncate">{choice.label}</span>
                {choice.detail && (
                  <span className="shrink-0 text-xs font-normal text-muted-foreground">
                    {choice.detail}
                  </span>
                )}
                <span className="size-4 shrink-0">
                  <RadioGroupPrimitive.Indicator asChild>
                    <Check className="size-4" aria-hidden="true" />
                  </RadioGroupPrimitive.Indicator>
                </span>
              </RadioGroupPrimitive.Item>
            ))}
          </RadioGroupPrimitive.Root>
          {effort && <EffortSlider control={effort} dir={dir} />}
        </div>
      </PopoverContent>
    </Popover>
  )
}
