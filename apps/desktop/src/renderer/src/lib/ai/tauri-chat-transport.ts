import {
  aiDocumentFormats,
  injectDocumentStateMessages,
  toolDefinitionsToToolSet
} from '@blocknote/xl-ai'
import type { ChatTransport, UIMessage, UIMessageChunk } from 'ai'
import { commands, type AiProvider, type InlineAiSettings } from '../../../../generated/bindings'

type ToolDefinitions = Parameters<typeof toolDefinitionsToToolSet>[0]

/**
 * Anthropic maps 'required' to tool_choice {type: "any"}, which newer Claude models reject with
 * a 400. Under 'auto' the model is steered to the tools by the BlockNote system prompt instead
 * of being forced (`ai-chat-server.ts:81`).
 */
export function toolChoiceFor(provider: AiProvider): 'auto' | 'required' {
  return provider === 'anthropic' ? 'auto' : 'required'
}

/**
 * The BlockNote AI extension's transport: the `streamText` call of Electron's inline chat
 * server (`ai-chat-server.ts:211`) run in the webview, its provider requests sent through Rust.
 * Settings are read on every send, so a change applies to the next request.
 */
export class TauriChatTransport implements ChatTransport<UIMessage> {
  constructor(
    private readonly loadSettings: () => Promise<InlineAiSettings> = () =>
      commands.aiInlineGetSettings()
  ) {}

  async sendMessages({
    messages,
    body,
    abortSignal
  }: Parameters<ChatTransport<UIMessage>['sendMessages']>[0]): Promise<
    ReadableStream<UIMessageChunk>
  > {
    // Load the Vercel AI SDK and provider adapters on first inline-AI request so
    // cold NotePage startup does not parse all four provider SDKs when AI is unused.
    const [settings, { convertToModelMessages, streamText }, { createLanguageModel }] =
      await Promise.all([this.loadSettings(), import('ai'), import('./language-model')])
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- BlockNote sends `{ toolDefinitions }` as the body (`sendMessageWithAIRequest.ts`)
    const { toolDefinitions } = (body ?? {}) as { toolDefinitions: ToolDefinitions }
    const result = streamText({
      model: createLanguageModel(settings),
      system: aiDocumentFormats.html.systemPrompt,
      messages: await convertToModelMessages(injectDocumentStateMessages(messages)),
      tools: toolDefinitionsToToolSet(toolDefinitions),
      toolChoice: toolChoiceFor(settings.provider),
      abortSignal
    })
    // The provider's or Rust's message (a missing key, an unreachable provider) reaches the AI
    // menu; neither ever carries the key.
    return result.toUIMessageStream({
      onError: (error) => (error instanceof Error ? error.message : String(error))
    })
  }

  reconnectToStream(): Promise<ReadableStream<UIMessageChunk> | null> {
    return Promise.resolve(null)
  }
}
