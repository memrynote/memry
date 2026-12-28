import type {
  ClaudeEffort,
  CodexReasoningEffort,
  LocalReasoningEffort
} from '@memry/contracts/ipc-agent'

import type { ModelTierEffort } from './composer-model-rows'

export interface ReasoningOption<Value extends string> {
  value: Value
  labelKey: string
}

export const claudeReasoningOptions: Array<ReasoningOption<ClaudeEffort>> = [
  { value: 'low', labelKey: 'agentChat.composer.claudeSettings.reasoning.low' },
  { value: 'medium', labelKey: 'agentChat.composer.claudeSettings.reasoning.medium' },
  { value: 'high', labelKey: 'agentChat.composer.claudeSettings.reasoning.high' },
  { value: 'xhigh', labelKey: 'agentChat.composer.claudeSettings.reasoning.extraHigh' },
  { value: 'max', labelKey: 'agentChat.composer.claudeSettings.reasoning.max' }
]

export const codexReasoningOptions: Array<ReasoningOption<CodexReasoningEffort>> = [
  { value: 'low', labelKey: 'agentChat.composer.codexSettings.reasoning.low' },
  { value: 'medium', labelKey: 'agentChat.composer.codexSettings.reasoning.medium' },
  { value: 'high', labelKey: 'agentChat.composer.codexSettings.reasoning.high' },
  { value: 'xhigh', labelKey: 'agentChat.composer.codexSettings.reasoning.extraHigh' }
]

export const localReasoningOptions: Array<ReasoningOption<LocalReasoningEffort>> = [
  { value: 'default', labelKey: 'agentChat.composer.localSettings.reasoning.default' },
  { value: 'high', labelKey: 'agentChat.composer.localSettings.reasoning.high' },
  { value: 'max', labelKey: 'agentChat.composer.localSettings.reasoning.max' }
]

/** The effort names of models whose ids carry the effort (Antigravity). */
export const tierLabelKeys: Record<ModelTierEffort, string> = {
  low: 'agentChat.composer.claudeSettings.reasoning.low',
  medium: 'agentChat.composer.claudeSettings.reasoning.medium',
  high: 'agentChat.composer.claudeSettings.reasoning.high',
  xhigh: 'agentChat.composer.claudeSettings.reasoning.extraHigh'
}

/** What the effort slider shows and changes, whichever backend owns the value. */
export interface EffortControl {
  labelKeys: string[]
  index: number
  onChange: (index: number) => void
}

export function effortControl<Value extends string>(
  options: ReadonlyArray<ReasoningOption<Value>>,
  value: Value,
  onChange: (value: Value) => void
): EffortControl {
  return {
    labelKeys: options.map((option) => option.labelKey),
    index: options.findIndex((option) => option.value === value),
    onChange: (index) => {
      const option = options[index]
      if (option) onChange(option.value)
    }
  }
}
