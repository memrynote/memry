import { spawnSync } from 'node:child_process'
import { resolve } from 'node:path'
import { FirstDeviceSetupRequestSchema, type RecoveryDataResponse } from '@memry/contracts/auth-api'

const helper = resolve(
  import.meta.dirname,
  '../../../crates/target/debug/examples/private_recovery'
)

export function createRecoveryKey() {
  const { status, stdout } = spawnSync(helper, ['create'], { timeout: 10_000 })
  if (status !== 0) throw new Error('Cannot create recovery key. Run build:core first.')
  const data: unknown = JSON.parse(stdout.toString())
  if (!data || typeof data !== 'object' || !('phrase' in data) || typeof data.phrase !== 'string')
    throw new Error('Missing recovery phrase')
  return { phrase: data.phrase, key: FirstDeviceSetupRequestSchema.parse(data) }
}

export function recoverVaultKey(phrase: string, { kdfSalt, keyVerifier }: RecoveryDataResponse) {
  const { status, stdout } = spawnSync(helper, ['recover'], {
    input: JSON.stringify([phrase, kdfSalt, keyVerifier]),
    timeout: 10_000
  })
  if (status === 2) throw new Error('Recovery phrase does not match')
  if (status !== 0 || stdout.length !== 32) throw new Error('Could not recover the vault key')
  return stdout
}
