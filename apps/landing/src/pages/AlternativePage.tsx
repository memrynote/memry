import { ALTERNATIVES, type AlternativeConfig } from '@/lib/alternatives'
import { AlternativePageV2 } from '@/v2/pages/alternatives/AlternativePageV2'

const byKey = (key: AlternativeConfig['pageKey']): AlternativeConfig => {
  const config = ALTERNATIVES.find((c) => c.pageKey === key)
  if (!config) throw new Error(`Missing alternative config: ${key}`)
  return config
}

export function ObsidianAlternativePage() {
  return <AlternativePageV2 config={byKey('obsidianAlternative')} />
}

export function NotionAlternativePage() {
  return <AlternativePageV2 config={byKey('notionAlternative')} />
}

export function NotePlanAlternativePage() {
  return <AlternativePageV2 config={byKey('noteplanAlternative')} />
}

export function CapacitiesAlternativePage() {
  return <AlternativePageV2 config={byKey('capacitiesAlternative')} />
}

export function EvernoteAlternativePage() {
  return <AlternativePageV2 config={byKey('evernoteAlternative')} />
}

export function LogseqAlternativePage() {
  return <AlternativePageV2 config={byKey('logseqAlternative')} />
}

export function AnytypeAlternativePage() {
  return <AlternativePageV2 config={byKey('anytypeAlternative')} />
}

export function AppleNotesAlternativePage() {
  return <AlternativePageV2 config={byKey('appleNotesAlternative')} />
}

export function BearAlternativePage() {
  return <AlternativePageV2 config={byKey('bearAlternative')} />
}

export function RoamAlternativePage() {
  return <AlternativePageV2 config={byKey('roamAlternative')} />
}

export function OneNoteAlternativePage() {
  return <AlternativePageV2 config={byKey('onenoteAlternative')} />
}

export function UpNoteAlternativePage() {
  return <AlternativePageV2 config={byKey('upnoteAlternative')} />
}

export function JoplinAlternativePage() {
  return <AlternativePageV2 config={byKey('joplinAlternative')} />
}

export function GoogleKeepAlternativePage() {
  return <AlternativePageV2 config={byKey('googleKeepAlternative')} />
}

export function TanaAlternativePage() {
  return <AlternativePageV2 config={byKey('tanaAlternative')} />
}

export function HeptabaseAlternativePage() {
  return <AlternativePageV2 config={byKey('heptabaseAlternative')} />
}

export function StandardNotesAlternativePage() {
  return <AlternativePageV2 config={byKey('standardNotesAlternative')} />
}

export function NotesnookAlternativePage() {
  return <AlternativePageV2 config={byKey('notesnookAlternative')} />
}

export function DayOneAlternativePage() {
  return <AlternativePageV2 config={byKey('dayOneAlternative')} />
}
