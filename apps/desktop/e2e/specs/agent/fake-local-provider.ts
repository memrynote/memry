// A fake local OpenAI-compatible server for the local agent backend, grown from the one in
// Electron's apps/desktop/tests/e2e/agent-chat-create-task.e2e.ts:147-262. It answers the model
// list and the capability probe (`ai/local_provider/probe.rs`) as Electron's does, and scripts a
// chat turn by the user's text, which the prompt ends with (`User: <text>`, see
// `agent/chat/prompt_golden.json`):
//   - `HOLD <name>` streams one chunk and keeps the reply open until `release(name)` or until
//     the app drops the request (Stop),
//   - `LOOP` calls `vault_get_tags` on every step that offers tools, and answers the tool-free
//     handoff step (`HANDOFF_SYSTEM`, `ai/local_agent/mod.rs:44`) with text,
//   - anything else is answered with `Reply to: <text>`.
import * as http from 'node:http'
import type { AddressInfo } from 'node:net'

export const FAKE_LOCAL_MODEL = 'fake-local'
export const LOOP_TOOL = 'vault_get_tags'
export const HANDOFF_REPLY = 'Handoff: the loop is cut off at the step limit.'

/** `HANDOFF_SYSTEM` of `ai/local_agent/mod.rs`, which only the last step of a turn carries. */
const HANDOFF_MARKER = 'This is the last model call of this turn'
const USER_PREFIX = '\nUser: '

type Json = Record<string, unknown>

interface Held {
  release: () => void
  /** The app closed the request before it was released. */
  dropped: boolean
}

export interface ChatTurnRequest {
  text: string
  hasTools: boolean
  handoff: boolean
  toolResults: number
}

export interface FakeLocalProvider {
  baseUrl: string
  /** Every streamed turn step, in arrival order. */
  readonly steps: ChatTurnRequest[]
  isHeld(name: string): boolean
  wasDropped(name: string): boolean
  release(name: string): void
  close(): Promise<void>
}

export async function startFakeLocalProvider(): Promise<FakeLocalProvider> {
  const steps: ChatTurnRequest[] = []
  const held = new Map<string, Held>()

  const streamTurn = (body: Json, response: http.ServerResponse): void => {
    const messages = Array.isArray(body.messages) ? (body.messages as Json[]) : []
    const step: ChatTurnRequest = {
      text: currentUserText(messages),
      hasTools: Array.isArray(body.tools) && body.tools.length > 0,
      handoff: messages.some(
        (message) => message.role === 'system' && contentText(message).includes(HANDOFF_MARKER)
      ),
      toolResults: messages.filter((message) => message.role === 'tool').length
    }
    // A title or summary run and the probe's streaming check carry no `User:` line.
    if (step.text) steps.push(step)

    const hold = /^HOLD (\S+)/.exec(step.text)
    if (hold) {
      const name = hold[1]
      openStream(response)
      writeChunk(response, { content: `Holding ${name}.` })
      const entry: Held = {
        dropped: false,
        release: () => {
          writeChunk(response, { content: ` Released ${name}.` })
          writeChunk(response, {}, 'stop')
          response.end('data: [DONE]\n\n')
        }
      }
      response.on('close', () => {
        if (!response.writableEnded) entry.dropped = true
      })
      held.set(name, entry)
      return
    }

    if (step.text === 'LOOP' && step.hasTools) {
      return sendStream(response, [
        {
          tool_calls: [
            {
              index: 0,
              id: `loop-${step.toolResults}`,
              type: 'function',
              function: { name: LOOP_TOOL, arguments: '{}' }
            }
          ]
        }
      ])
    }
    if (step.text === 'LOOP' && step.handoff) {
      return sendStream(response, [{ content: HANDOFF_REPLY }])
    }
    return sendStream(response, [{ content: step.text ? `Reply to: ${step.text}` : 'ok' }])
  }

  // oxlint-disable-next-line typescript/no-misused-promises -- the async handler catches its own errors and always answers the response
  const server = http.createServer(async (request, response) => {
    try {
      const url = new URL(request.url ?? '/', 'http://127.0.0.1')
      if (request.method === 'GET' && url.pathname === '/v1/models') {
        return sendJson(response, { data: [{ id: FAKE_LOCAL_MODEL }] })
      }
      if (request.method === 'POST' && url.pathname === '/v1/chat/completions') {
        const body = await readJson(request)
        if (body.stream === true) return streamTurn(body, response)
        return sendJson(response, completionForProbe(body))
      }
      response.writeHead(404)
      response.end()
    } catch {
      response.writeHead(500, { 'content-type': 'text/plain' })
      response.end('Fake local OpenAI server error')
    }
  })

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address() as AddressInfo

  return {
    baseUrl: `http://127.0.0.1:${port}/v1`,
    steps,
    isHeld: (name) => held.has(name),
    wasDropped: (name) => held.get(name)?.dropped === true,
    release: (name) => {
      const entry = held.get(name)
      if (!entry) throw new Error(`no held reply named ${name}`)
      entry.release()
    },
    close: async () => {
      server.closeAllConnections()
      await new Promise<void>((resolve) => server.close(() => resolve()))
    }
  }
}

function contentText(message: Json): string {
  const { content } = message
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  return content
    .map((part) => (typeof part?.text === 'string' ? (part.text as string) : ''))
    .join('')
}

/** The user's text of this turn: what follows the prompt's last `User: ` line. */
function currentUserText(messages: Json[]): string {
  const prompt = messages.findLast((message) => message.role === 'user')
  if (!prompt) return ''
  const text = contentText(prompt)
  const at = text.lastIndexOf(USER_PREFIX)
  return at === -1 ? '' : text.slice(at + USER_PREFIX.length).trim()
}

/** The probe's named echo call and its continuation (`probe.rs` `tool_probe`), as in Electron. */
function completionForProbe(body: Json): Json {
  if (Array.isArray(body.tools)) {
    return {
      choices: [
        {
          message: {
            role: 'assistant',
            content: null,
            tool_calls: [
              {
                id: 'probe-1',
                type: 'function',
                function: { name: 'memry_probe_echo', arguments: '{"text":"ok"}' }
              }
            ]
          }
        }
      ]
    }
  }
  return { choices: [{ message: { role: 'assistant', content: 'ok' } }] }
}

async function readJson(request: http.IncomingMessage): Promise<Json> {
  let body = ''
  for await (const piece of request) body += piece
  return body ? (JSON.parse(body) as Json) : {}
}

function chunk(delta: Json, finishReason: string | null = null): Json {
  return {
    id: 'chatcmpl-local-e2e',
    object: 'chat.completion.chunk',
    created: 0,
    model: FAKE_LOCAL_MODEL,
    choices: [{ index: 0, delta, finish_reason: finishReason }]
  }
}

function openStream(response: http.ServerResponse): void {
  response.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' })
}

function writeChunk(response: http.ServerResponse, delta: Json, finishReason?: string): void {
  response.write(`data: ${JSON.stringify(chunk(delta, finishReason ?? null))}\n\n`)
}

function sendStream(response: http.ServerResponse, deltas: Json[]): void {
  openStream(response)
  for (const delta of deltas) writeChunk(response, delta)
  const last = deltas.at(-1)
  writeChunk(response, {}, last && 'tool_calls' in last ? 'tool_calls' : 'stop')
  response.end('data: [DONE]\n\n')
}

function sendJson(response: http.ServerResponse, body: unknown): void {
  response.writeHead(200, { 'content-type': 'application/json' })
  response.end(JSON.stringify(body))
}
