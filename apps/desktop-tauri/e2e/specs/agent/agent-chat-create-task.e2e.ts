// A Claude turn and a local-model turn each create a task through the approval gate (Electron's
// apps/desktop/tests/e2e/agent-chat-create-task.e2e.ts:69-144). The stub `claude` of
// `e2e/fixtures` (`claude.cmd` on Windows) calls `vault_create_task` on the app's MCP server with
// the turn's grant; the local turn talks to a fake OpenAI-compatible server in this process, which
// asks for the same tool. Either way the task lands only once the card is approved.
import * as http from 'node:http'
import type { AddressInfo } from 'node:net'

import {
  AGENT_TASK_CREATE_TIMEOUT_MS,
  approveAgentToolCall,
  enableManualAgentToolApproval,
  getAgentComposer,
  hasTaskTitled,
  openAgentChat,
  selectAgentModel,
  useStubClis
} from '../../harness/agent-chat'
import {
  createNote,
  navigateTo,
  showAllTasksScope,
  waitForAppReady,
  waitForVaultReady
} from '../../harness/app-helpers'
import { test, expect } from '../../harness/test'
import { invoke } from '../../harness/vault-commands'

useStubClis()

type Json = Record<string, unknown>

test.describe('Agent chat create-task flow', () => {
  test('creates a task through the approval gate from an active note', async ({ page }) => {
    await waitForAppReady(page)
    await waitForVaultReady(page)
    await createNote(page, 'Agent source note', 'Remember to buy milk after work.')
    await enableManualAgentToolApproval(page)

    await openAgentChat(page)

    const composer = getAgentComposer(page)
    await expect(composer).toBeEnabled()
    await composer.fill('Create a task from the current note')
    await composer.press('Enter')

    await approveAgentToolCall(page, /Creating task.*Awaiting approval/i)

    await expect
      .poll(() => hasTaskTitled(page, 'Buy milk'), { timeout: AGENT_TASK_CREATE_TIMEOUT_MS })
      .toBe(true)

    await navigateTo(page, 'tasks')
    await showAllTasksScope(page)
    await expect(page.getByRole('button', { name: 'Task: Buy milk' })).toBeVisible()
  })

  test('creates a task through a fake local OpenAI-compatible server', async ({ page }) => {
    const local = await startFakeLocalOpenAiServer()
    try {
      await waitForAppReady(page)
      await waitForVaultReady(page)
      await createNote(page, 'Local agent source note', 'Remember to buy milk after work.')
      await enableManualAgentToolApproval(page)
      await invoke(page, 'agent_set_local_provider_settings', {
        input: {
          preset: 'custom',
          baseUrl: local.baseUrl,
          model: 'fake-local',
          allowNonLoopback: false
        }
      })

      await openAgentChat(page)
      // The local backend is picked by picking its model: `fake-local` is the id set on the
      // provider above, and the picker lists it under Local.
      await selectAgentModel(page, 'fake-local', 'fake-local')

      const composer = getAgentComposer(page)
      await expect(composer).toBeEnabled()
      await composer.fill('Create a task from the current note')
      await composer.press('Enter')

      await approveAgentToolCall(page, /Creating task.*Awaiting approval/i)

      await expect
        .poll(() => hasTaskTitled(page, 'Buy milk'), { timeout: AGENT_TASK_CREATE_TIMEOUT_MS })
        .toBe(true)
    } finally {
      await new Promise<void>((resolve) => local.server.close(() => resolve()))
    }
  })
})

async function startFakeLocalOpenAiServer(): Promise<{ server: http.Server; baseUrl: string }> {
  const server = http.createServer((request, response) => {
    answer(request, response).catch(() => {
      response.writeHead(500, { 'content-type': 'text/plain' })
      response.end('Fake local OpenAI server error')
    })
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address() as AddressInfo
  return { server, baseUrl: `http://127.0.0.1:${address.port}/v1` }
}

async function answer(request: http.IncomingMessage, response: http.ServerResponse): Promise<void> {
  const url = new URL(request.url ?? '/', 'http://127.0.0.1')
  if (request.method === 'GET' && url.pathname === '/v1/models') {
    return sendJson(response, { data: [{ id: 'fake-local' }] })
  }
  if (request.method === 'POST' && url.pathname === '/v1/chat/completions') {
    const body = await readJson(request)
    if (!body.stream) return sendJson(response, completionForProbe(body))
    return sendStream(response, streamChunksFor(body))
  }
  response.writeHead(404)
  response.end()
}

async function readJson(request: http.IncomingMessage): Promise<Json> {
  let body = ''
  for await (const part of request) body += String(part)
  return body ? (JSON.parse(body) as Json) : {}
}

/** The non-streamed probe: with tools it asks for the probe tool, without it answers `ok`. */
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

function streamChunksFor(body: Json): Json[] {
  const messages = Array.isArray(body.messages) ? (body.messages as Json[]) : []
  if (messages.some((message) => message.role === 'tool')) {
    return [chunk({ content: 'Created Buy milk.' }), chunk({}, 'stop')]
  }

  const tools = Array.isArray(body.tools) ? (body.tools as Array<{ function?: Json }>) : []
  if (tools.some((tool) => tool.function?.name === 'vault_create_task')) {
    return [
      chunk({
        tool_calls: [
          {
            index: 0,
            id: 'call-create-task',
            type: 'function',
            function: {
              name: 'vault_create_task',
              arguments: JSON.stringify({
                title: 'Buy milk',
                notes: 'Created from the current note.'
              })
            }
          }
        ]
      }),
      chunk({}, 'tool_calls')
    ]
  }

  return [chunk({ content: 'ok' }), chunk({}, 'stop')]
}

function chunk(delta: Json, finishReason: string | null = null): Json {
  return {
    id: 'chatcmpl-local-e2e',
    object: 'chat.completion.chunk',
    created: 0,
    model: 'fake-local',
    choices: [{ index: 0, delta, finish_reason: finishReason }]
  }
}

function sendJson(response: http.ServerResponse, body: unknown): void {
  response.writeHead(200, { 'content-type': 'application/json' })
  response.end(JSON.stringify(body))
}

function sendStream(response: http.ServerResponse, chunks: Json[]): void {
  response.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' })
  for (const item of chunks) response.write(`data: ${JSON.stringify(item)}\n\n`)
  response.end('data: [DONE]\n\n')
}
