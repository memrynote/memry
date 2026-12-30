import type { V2FaqItem, V2WorksWithCard } from '../../components/V2InnerPrimitives'

export interface AgentRuntimeRow {
  readonly id: string
  readonly name: string
  readonly subtitle: string
  readonly logoSrc: string
  readonly badgeClass: string
  readonly status: 'Detected' | 'Local'
}

export const AGENT_RUNTIMES: readonly AgentRuntimeRow[] = [
  {
    id: 'claude',
    name: 'Claude Code',
    subtitle: 'CLI · your subscription',
    logoSrc: '/agent-logos/claude.svg',
    badgeClass: 'bg-[#F5E6DF] p-[5px]',
    status: 'Detected'
  },
  {
    id: 'codex',
    name: 'Codex',
    subtitle: 'CLI · your ChatGPT login',
    logoSrc: '/agent-logos/codex.svg',
    badgeClass: 'overflow-hidden bg-white p-[3px]',
    status: 'Detected'
  },
  {
    id: 'antigravity',
    name: 'Antigravity',
    subtitle: 'CLI',
    logoSrc: '/agent-logos/antigravity.svg',
    badgeClass: 'border border-black/5 bg-white p-[4px]',
    status: 'Detected'
  },
  {
    id: 'ollama',
    name: 'Ollama',
    subtitle: 'Runs on this machine',
    logoSrc: '/agent-logos/ollama.svg',
    badgeClass: 'border border-black/5 bg-white p-[4px]',
    status: 'Local'
  },
  {
    id: 'lm-studio',
    name: 'LM Studio',
    subtitle: 'Runs on this machine',
    logoSrc: '/agent-logos/lmstudio.svg',
    badgeClass: 'border border-black/5 bg-[#F3EEFC] p-[5px]',
    status: 'Local'
  }
]

export type LocalPresetId = 'ollama' | 'lmstudio' | 'llamacpp' | 'custom'

export interface LocalModelPreset {
  readonly id: LocalPresetId
  readonly label: string
  readonly baseUrl: string
  readonly model: string
  readonly nonLoopbackDefault: boolean
}

export const LOCAL_MODEL_PRESETS: readonly LocalModelPreset[] = [
  {
    id: 'ollama',
    label: 'Ollama',
    baseUrl: 'http://localhost:11434/v1',
    model: 'llama3.1:8b',
    nonLoopbackDefault: false
  },
  {
    id: 'lmstudio',
    label: 'LM Studio',
    baseUrl: 'http://localhost:1234/v1',
    model: 'qwen2.5-14b-instruct',
    nonLoopbackDefault: false
  },
  {
    id: 'llamacpp',
    label: 'llama.cpp',
    baseUrl: 'http://127.0.0.1:8080/v1',
    model: 'gemma-3-12b-it',
    nonLoopbackDefault: false
  },
  {
    id: 'custom',
    label: 'Custom',
    baseUrl: 'http://localhost:8000/v1',
    model: 'your-model-id',
    nonLoopbackDefault: true
  }
]

export const MCP_TOOL_ROWS = [
  { name: 'vault_search_notes', access: 'read' as const },
  { name: 'vault_read_note', access: 'read' as const },
  { name: 'vault_list_tasks', access: 'read' as const },
  { name: 'vault_get_journal_entry', access: 'read' as const },
  { name: 'vault_list_inbox_items', access: 'read' as const },
  { name: 'vault_update_note', access: 'denied' as const }
] as const

export const AI_AGENT_WORKS_WITH: readonly V2WorksWithCard[] = [
  {
    label: 'Inbox',
    title: 'Inbox',
    description:
      'Ask it to sort this week’s captures. It tags, snoozes or archives once you approve.',
    to: '/features/inbox',
    badgeTone: 'peach'
  },
  {
    label: 'Tasks',
    title: 'Tasks',
    description: 'It creates, moves and completes tasks in your projects, one approval at a time.',
    to: '/features/tasks',
    badgeTone: 'sage'
  },
  {
    label: 'CLI',
    title: 'Command line',
    description: 'Script the same vault from your terminal with the memrynote command.',
    to: '/cli',
    badgeTone: 'stone'
  }
]

export const AI_AGENT_FAQ: readonly V2FaqItem[] = [
  {
    id: 'api-key',
    question: 'Do I need an API key?',
    answer:
      'No. The agent uses the Claude Code, Codex or Antigravity CLI you already signed in to, or a local model through Ollama, LM Studio or llama.cpp. If a custom endpoint needs a key, it is stored in your OS keychain.'
  },
  {
    id: 'off-by-default',
    question: 'Is the agent on by default?',
    answer:
      'No. The AI agent is completely optional and stays off until you enable it in Settings. You can turn it off again anytime without affecting the rest of your vault.'
  },
  {
    id: 'where-notes-go',
    question: 'Where do my notes go when I ask something?',
    answer:
      'Directly to the backend you chose—never through a memrynote AI server. With Ollama, LM Studio, or llama.cpp, your notes and prompts stay on your computer. With a CLI runtime like Claude Code, Codex, or Antigravity, requests go straight to that provider under your own account.'
  },
  {
    id: 'writes-approval',
    question: 'Can it change my notes without asking?',
    answer:
      'No. Note and journal edits appear as suggestions right inside the page for you to accept or reject. Tool writes pause for approval—you can allow once, for this chat, or for this vault, and deletes always ask.'
  },
  {
    id: 'external-mcp',
    question: 'Can Cursor or Claude Desktop use my vault?',
    answer:
      'Yes. memrynote runs a local MCP server on 127.0.0.1 with 73 vault tools so Cursor, Claude Desktop, and Zed can read your vault. External clients are strictly read-only—write tools return PERMISSION_DENIED.'
  },
  {
    id: 'cost',
    question: 'Does the agent cost extra?',
    answer:
      'No. The AI agent works on the Free plan with no extra fee from memrynote. You only use the local model or CLI subscription you already have.'
  }
]
