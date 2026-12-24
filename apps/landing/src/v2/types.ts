export type DemoSceneId =
  | 'home'
  | 'inbox'
  | 'notes'
  | 'tasks'
  | 'journal'
  | 'calendar'
  | 'canvas'
  | 'agent'

export type V2Theme = 'light' | 'dark'

export type TriageTarget = 'note' | 'task' | 'event' | 'reminder'

export type HeroWord = {
  readonly id: string
  readonly word: string
  readonly iconSrc: string
  readonly darkIconSrc: string
  readonly iconAlt: string
}

export type CompanionDeviceKind = 'iphone' | 'ipad'

export type CompanionDeviceSpec = {
  readonly kind: CompanionDeviceKind
  readonly side?: 'start' | 'end'
  readonly lightSrc: string
  readonly darkSrc: string
  readonly alt: string
}

export type DemoTabSpec = {
  readonly id: DemoSceneId
  readonly label: string
  readonly lightSrc: string
  readonly darkSrc: string
  readonly alt: string
  readonly companion?: CompanionDeviceSpec
}

export type CaptureCardKind = 'link' | 'voice' | 'clip' | 'image' | 'post' | 'pdf'

export type CaptureCardSpec = {
  readonly id: string
  readonly kind: CaptureCardKind
  readonly label: string
  readonly age: string
  readonly folder: string
}

export type QuickAddTokenKind = 'text' | 'date' | 'priority' | 'project' | 'tag' | 'repeat' | 'link'

export type QuickAddSegment = {
  readonly kind: QuickAddTokenKind
  readonly raw: string
}

export type ParsedQuickTask = {
  readonly segments: readonly QuickAddSegment[]
  readonly title: string
  readonly dateLabel: string | null
  readonly priorityLabel: string | null
  readonly projectLabel: string | null
  readonly tags: readonly string[]
  readonly repeatLabel: string | null
  readonly linkedNote: string | null
}

export type GraphNodeKind = 'note' | 'task' | 'day' | 'tag'

export type GraphNode = {
  readonly id: string
  readonly x: number
  readonly y: number
  readonly r: number
  readonly kind: GraphNodeKind
  readonly label?: string
  readonly labelX?: number
  readonly labelY?: number
  readonly featured?: boolean
}

export type GraphEdge = readonly [string, string]

export type PlanDayId = 'mon' | 'tue' | 'wed' | 'thu' | 'fri' | 'sat' | 'sun'

export type UnscheduledTask = {
  readonly id: string
  readonly title: string
  readonly defaultDay?: PlanDayId
}

export type ScheduledEvent = {
  readonly id: string
  readonly day: PlanDayId
  readonly title: string
  readonly time?: string
  readonly topPx: number
  readonly heightPx: number
  readonly tone: 'calendar' | 'task'
}

export type CalendarSource = {
  readonly id: string
  readonly name: string
  readonly detail: string
  readonly badgeBg: string
  readonly badgeText: string
  readonly initialEnabled: boolean
  readonly icon: 'letter' | 'arrow' | 'device'
}

export type FeatureModuleId = 'inbox' | 'journal' | 'tasks' | 'calendar' | 'graph' | 'canvas'

export type FeatureModuleSpec = {
  readonly id: FeatureModuleId
  readonly label: string
  readonly description: string
  readonly defaultEnabled: boolean
}

export type PricingPlanId = 'free' | 'plus' | 'pro' | 'believer'

export type PricingPlanSpec = {
  readonly id: PricingPlanId
  readonly badge: string
  readonly price: string
  readonly unit: string
  readonly cardUnit: string
  readonly title: string
  readonly popular?: boolean
  readonly line1: string
  readonly line2: string
}

export type FaqEntry = {
  readonly id: string
  readonly question: string
  readonly answer: string
  readonly link?: {
    readonly label: string
    readonly to: string
  }
}

export type ImportAppSpec = {
  readonly id: string
  readonly name: string
  readonly logoSrc: string
}

export type AgentThreadId = 'lisbon' | 'inbox' | 'may'

export type AgentToolStep = {
  readonly tool: string
  readonly arg: string
  readonly result: string
}

export type AgentThreadSpec = {
  readonly id: AgentThreadId
  readonly title: string
  readonly prompt: string
  readonly tools: readonly AgentToolStep[]
  readonly proposalTitle: string
  readonly additions: number
  readonly deletions: number
  readonly proposalSummary: string
  readonly appliedSummary: string
}
