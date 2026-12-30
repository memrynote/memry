import type { AllFeatureItem } from './all-features-data'

export const CONNECT_A_CLOUD_AI_PROVIDER_GUIDE = {
  id: 'connect-a-cloud-ai-provider',
  title: 'Connect a cloud AI provider',
  description: 'Use OpenAI, Anthropic, or Google Gemini for inline editing on desktop.',
  pillar: 'agent',
  guide: '/features/connect-a-cloud-ai-provider'
} satisfies AllFeatureItem

export const DOWNLOAD_ADDITIONAL_OCR_LANGUAGES_GUIDE = {
  id: 'download-additional-ocr-languages',
  title: 'Download additional OCR languages',
  description: 'Add a text recognition language to search scanned PDFs and images on desktop.',
  pillar: 'workspace',
  guide: '/features/download-additional-ocr-languages'
} satisfies AllFeatureItem

export const NARROW_SEARCH_RESULTS_WITH_FILTERS_GUIDE = {
  id: 'narrow-search-results-with-filters',
  title: 'Narrow search results with filters',
  description: 'Combine type, modified date, and tag filters to narrow your vault search.',
  pillar: 'workspace',
  guide: '/features/narrow-search-results-with-filters'
} satisfies AllFeatureItem

export const RUN_A_CUSTOM_PROMPT_ON_SELECTED_TEXT_GUIDE = {
  id: 'run-a-custom-prompt-on-selected-text',
  title: 'Run a custom prompt on selected text',
  description: 'Give Inline AI a one-off instruction for a passage and review the proposed edit.',
  pillar: 'agent',
  guide: '/features/run-a-custom-prompt-on-selected-text'
} satisfies AllFeatureItem

export const RUN_A_LOCAL_AI_MODEL_WITH_OLLAMA_GUIDE = {
  id: 'run-a-local-ai-model-with-ollama',
  title: 'Run a local AI model with Ollama',
  description: 'Use Ollama on your computer as the inline editing provider in MemryNote desktop.',
  pillar: 'agent',
  guide: '/features/run-a-local-ai-model-with-ollama'
} satisfies AllFeatureItem

export const SEARCH_BY_MEANING_GUIDE = {
  id: 'search-by-meaning',
  title: 'Search by meaning',
  description: 'Find notes by meaning, even when you don’t remember the exact words.',
  pillar: 'workspace',
  guide: '/features/search-by-meaning'
} satisfies AllFeatureItem

export const USE_AN_AGENT_FROM_YOUR_TERMINAL_GUIDE = {
  id: 'use-an-agent-from-your-terminal',
  title: 'Use an agent from your terminal',
  description: 'Read a note over local MCP and make an optional edit with the desktop CLI.',
  pillar: 'agent',
  guide: '/features/use-an-agent-from-your-terminal'
} satisfies AllFeatureItem
