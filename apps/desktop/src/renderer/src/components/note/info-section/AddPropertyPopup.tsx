import { useCallback, useState } from 'react'
import { Picker } from '@/components/ui/picker'
import { useVaultProperties } from '@/hooks/use-vault-properties'
import { type PropertyType, PROPERTY_TYPE_CONFIG, PROPERTY_TYPES, type NewProperty } from './types'
import { getPropertyLabel } from '@/lib/contract-display-names'
import { useT } from '@memry/i18n/renderer'
import { PROJECT_PROPERTY_KEY } from '@memry/contracts/property-types'

const MAX_EXISTING = 5
const NO_NAMES: string[] = []

interface AddPropertyPopupProps {
  onAdd: (property: NewProperty) => void
  open?: boolean
  onOpenChange?: (open: boolean) => void
  disabled?: boolean
  /**
   * Types this surface cannot store at all — omitted from the list entirely.
   * Distinct from the single-instance rule below: this one is about the
   * surface (a template cannot store a relation), not about what the entity
   * already has.
   */
  excludeTypes?: PropertyType[]
  /** Property names already on the entity — a second `project` is shown but disabled. */
  existingNames?: string[]
  children: React.ReactNode
}

export function AddPropertyPopup({
  onAdd,
  open: controlledOpen,
  onOpenChange: controlledOnOpenChange,
  disabled = false,
  excludeTypes,
  existingNames,
  children
}: AddPropertyPopupProps): React.JSX.Element {
  const [internalOpen, setInternalOpen] = useState(false)
  const open = controlledOpen ?? internalOpen

  const handleOpenChange = useCallback(
    (next: boolean) => {
      if (controlledOpen === undefined) setInternalOpen(next)
      controlledOnOpenChange?.(next)
    },
    [controlledOpen, controlledOnOpenChange]
  )

  return (
    <Picker open={open} onOpenChange={handleOpenChange}>
      <Picker.Trigger asChild disabled={disabled}>
        {children}
      </Picker.Trigger>
      <Picker.Content width={240} align="start">
        <AddPropertyForm onAdd={onAdd} excludeTypes={excludeTypes} existingNames={existingNames} />
      </Picker.Content>
    </Picker>
  )
}

type AddPropertyFormProps = Pick<AddPropertyPopupProps, 'onAdd' | 'excludeTypes' | 'existingNames'>

/**
 * Mounted only while the popup is open, so the vault's properties load on open
 * and the typed name starts empty each time. A row's click runs before the
 * picker closes itself.
 */
function AddPropertyForm({
  onAdd,
  excludeTypes,
  existingNames = NO_NAMES
}: AddPropertyFormProps): React.JSX.Element {
  const { t } = useT('notes')
  const [propertyName, setPropertyName] = useState('')
  const vaultProperties = useVaultProperties(true)
  const hasProject = existingNames.includes(PROJECT_PROPERTY_KEY)
  const query = propertyName.trim().toLowerCase()

  const offeredTypes = excludeTypes?.length
    ? PROPERTY_TYPES.filter((type) => !excludeTypes.includes(type))
    : PROPERTY_TYPES

  const onEntity = new Set(existingNames.map((name) => name.toLowerCase()))
  const matches = vaultProperties
    .filter(
      (property) =>
        !onEntity.has(property.name.toLowerCase()) &&
        offeredTypes.includes(property.type) &&
        property.name.toLowerCase().includes(query)
    )
    .toSorted(
      (a, b) => Number(b.name.toLowerCase() === query) - Number(a.name.toLowerCase() === query)
    )
    .slice(0, MAX_EXISTING)
  // A typed name that is already a vault property is that property, so its stored type wins.
  const nameTaken =
    propertyName.trim() === PROJECT_PROPERTY_KEY ||
    matches.some((property) => property.name.toLowerCase() === query)

  const addOfType = (type: PropertyType): void => {
    // The project link is keyed off one reserved frontmatter key, so the name is
    // not the user's to choose — a second `project 2` would render but never link.
    if (type === 'project') {
      onAdd({ name: PROJECT_PROPERTY_KEY, type: 'project' })
      return
    }
    onAdd({ name: propertyName.trim() || PROPERTY_TYPE_CONFIG[type].label, type })
  }

  const handleInputKeyDown = useCallback((e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter') {
      e.preventDefault()
      const list = e.currentTarget.closest('[data-slot="picker-content"]')
      const firstItem = list?.querySelector<HTMLButtonElement>(
        '[data-slot="picker-item"]:not([disabled])'
      )
      firstItem?.focus()
    }
  }, [])

  const propertyTypeLabels: Record<PropertyType, string> = {
    text: t('properties.types.text'),
    number: t('properties.types.number'),
    date: t('properties.types.date'),
    checkbox: t('properties.types.checkbox'),
    url: t('properties.types.url'),
    status: t('properties.types.status'),
    select: t('properties.types.select'),
    multiselect: t('properties.types.multiselect'),
    relation: t('properties.types.relation'),
    project: t('properties.types.project')
  }

  return (
    <>
      <div className="flex items-center gap-1.5 px-2 py-1.5 border-b border-border">
        <div className="flex-1 flex items-center gap-1.5 rounded-[5px] bg-surface px-2 py-1 border border-border">
          <input
            type="text"
            value={propertyName}
            onChange={(e) => setPropertyName(e.target.value)}
            onKeyDown={handleInputKeyDown}
            onClick={(e) => e.stopPropagation()}
            placeholder={t('properties.namePlaceholder')}
            className="flex-1 min-w-0 bg-transparent text-[13px] leading-4 text-foreground placeholder:text-muted-foreground/40 outline-none"
            aria-label={t('properties.nameAria')}
          />
        </div>
      </div>
      <div className="min-h-0 overflow-y-auto">
        {matches.length > 0 && (
          <Picker.Section label={t('properties.existingSection')}>
            <Picker.List>
              {matches.map((property) => {
                const IconComponent = PROPERTY_TYPE_CONFIG[property.type].icon
                return (
                  <Picker.Item
                    key={property.name}
                    value={`existing:${property.name}`}
                    label={getPropertyLabel(property.name)}
                    description={t('properties.existingUsage', {
                      type: propertyTypeLabels[property.type],
                      count: property.usage
                    })}
                    onClick={() => onAdd({ name: property.name, type: property.type })}
                    icon={
                      <span className="text-muted-foreground">
                        <IconComponent className="size-4" />
                      </span>
                    }
                  />
                )
              })}
            </Picker.List>
          </Picker.Section>
        )}
        <Picker.Section label={t('properties.typeSection')}>
          <Picker.List>
            {offeredTypes.map((propType) => {
              const IconComponent = PROPERTY_TYPE_CONFIG[propType].icon
              return (
                <Picker.Item
                  key={propType}
                  value={propType}
                  label={propertyTypeLabels[propType]}
                  disabled={propType === 'project' ? hasProject : nameTaken}
                  onClick={() => addOfType(propType)}
                  icon={
                    <span className="text-muted-foreground">
                      <IconComponent className="size-4" />
                    </span>
                  }
                />
              )
            })}
          </Picker.List>
        </Picker.Section>
      </div>
    </>
  )
}
