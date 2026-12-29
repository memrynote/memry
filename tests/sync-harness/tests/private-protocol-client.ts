import assert from 'node:assert/strict'
import vectors from '@memry/contracts/test-vectors/self-hosted.json' with { type: 'json' }
import { PrivateProtocolDriver, PrivateProtocolError } from '../src/private-protocol.js'

const { server, login } = vectors.private
const driver = new PrivateProtocolDriver({ ...server, origin: process.argv[2] })
const pending = await driver.exchangeOperatorCredential(login.credential)
await assert.rejects(
  driver.registerDevice(pending),
  (error) => error instanceof PrivateProtocolError && error.status === 501
)
