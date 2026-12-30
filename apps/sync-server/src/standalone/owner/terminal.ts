import { once } from 'node:events'
import { lstatSync, unlinkSync } from 'node:fs'
import { createConnection, createServer } from 'node:net'
import type { DatabaseSync } from 'node:sqlite'
import { z } from 'zod'
import { SelfHostedIdentitySchema, type SelfHostedIdentity } from '@memry/contracts/self-hosted'
import { issueCredential } from './store'

// Relative to the validated private volume. Long absolute Unix socket paths can truncate.
const socket = 'operator.sock'

export async function listenForLogin(db: DatabaseSync, identity: SelfHostedIdentity) {
  // Only the exclusive SQLite writer can remove a socket left by a killed instance.
  if (lstatSync(socket, { throwIfNoEntry: false })?.isSocket()) unlinkSync(socket)
  const server = createServer((client) => {
    client.on('error', () => console.error('Operator terminal disconnected'))
    try {
      const credential = issueCredential(db, identity)
      client.end(JSON.stringify({ ...identity, credential }))
    } catch {
      console.error('Operator login unavailable. Check setup state and storage.')
      client.end()
    }
  })
  server.listen(socket)
  await once(server, 'listening')
  return server
}

export async function login() {
  if (!process.stdin.isTTY || !process.stdout.isTTY)
    throw new Error('Interactive terminal required')
  const client = createConnection(socket)
  client.setTimeout(5000, () => client.destroy(new Error('Login timed out')))
  let reply = ''
  client.setEncoding('utf8')
  for await (const chunk of client) reply += chunk
  const { origin, instanceId, credential } = SelfHostedIdentitySchema.extend({
    credential: z.string().regex(/^[0-9a-f]{64}$/)
  }).parse(JSON.parse(reply))
  process.stdout.write(
    `Server: ${origin}\nInstance: ${instanceId}\nOne-use credential (5 minutes): ${credential}\n`
  )
}
