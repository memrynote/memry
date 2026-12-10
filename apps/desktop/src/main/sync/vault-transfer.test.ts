import { describe, it, expect, beforeAll } from 'vitest'
import sodium from 'libsodium-wrappers-sumo'
import { KEY_DERIVATION_CONTEXTS } from '@memry/contracts/crypto'

import { deriveKey } from '../crypto/keys'
import {
  buildVaultTransfer,
  encryptVaultTransfer,
  decryptVaultTransfer,
  openTransferredNames,
  type VaultTransfer
} from './vault-transfer'
import { encryptVaultName } from './vault-name-crypto'

const SESSION = '11111111-1111-1111-1111-111111111111'
const transfer: VaultTransfer = {
  version: 1,
  vaults: [{ vaultUuid: '8945f5fd-0e05-45f5-bae5-2979737aa0d0' }]
}

beforeAll(async () => {
  // oxlint-disable-next-line import/no-named-as-default-member -- default import required: tests vi.mock libsodium-wrappers-sumo with only a default export
  await sodium.ready
})

const keys = () => ({
  encKey: sodium.randombytes_buf(32),
  macKey: sodium.randombytes_buf(32)
})

describe('vault-transfer', () => {
  it('round-trips an encrypted vault list', () => {
    const { encKey, macKey } = keys()
    const enc = encryptVaultTransfer({ transfer, sessionId: SESSION, encKey, macKey })
    const out = decryptVaultTransfer({ ...enc, sessionId: SESSION, encKey, macKey })
    expect(out).toEqual(transfer)
  })

  it('builds a transfer from a server vault list', () => {
    const t = buildVaultTransfer([
      { vaultUuid: 'v-a', itemCount: 367, createdAt: 1000 },
      { vaultUuid: 'v-b', itemCount: 4, createdAt: 2000 }
    ])
    expect(t).toEqual({
      version: 1,
      vaults: [
        { vaultUuid: 'v-a', itemCount: 367, createdAt: 1000 },
        { vaultUuid: 'v-b', itemCount: 4, createdAt: 2000 }
      ]
    })
  })

  it('carries each sealed name and opens it with the master key on the other side', async () => {
    const masterKey = sodium.randombytes_buf(32)
    const nameKey = await deriveKey(masterKey, KEY_DERIVATION_CONTEXTS.VAULT_KEY, 32)
    const sealed = encryptVaultName('Work', nameKey, 'v-a')
    const t = buildVaultTransfer([
      { vaultUuid: 'v-a', itemCount: 3, createdAt: 1000, ...sealed },
      { vaultUuid: 'v-b', itemCount: 4, createdAt: 2000, encryptedName: null, nameNonce: null }
    ])
    expect(t.vaults[0]).toEqual({ vaultUuid: 'v-a', itemCount: 3, createdAt: 1000, ...sealed })
    expect(t.vaults[1]).toEqual({ vaultUuid: 'v-b', itemCount: 4, createdAt: 2000 })

    const { encKey, macKey } = keys()
    const enc = encryptVaultTransfer({ transfer: t, sessionId: SESSION, encKey, macKey })
    const out = decryptVaultTransfer({ ...enc, sessionId: SESSION, encKey, macKey })
    expect(await openTransferredNames(out.vaults, masterKey)).toEqual(['Work', null])
  })

  it('reads a name that does not open, or is not one, as none without failing the block', async () => {
    const masterKey = sodium.randombytes_buf(32)
    const nameKey = await deriveKey(masterKey, KEY_DERIVATION_CONTEXTS.VAULT_KEY, 32)
    const forOther = encryptVaultName('Work', nameKey, 'v-other')
    // Rows as an approver could send them, outside this build's types.
    const rows = JSON.stringify([
      { vaultUuid: 'v-a', ...forOther },
      { vaultUuid: 'v-b', encryptedName: 7, nameNonce: 'AAAA' },
      { vaultUuid: 'v-c', encryptedName: 'A'.repeat(2049), nameNonce: 'AAAA' }
    ])
    const { encKey, macKey } = keys()
    const enc = encryptVaultTransfer({
      transfer: { version: 1, vaults: JSON.parse(rows) as VaultTransfer['vaults'] },
      sessionId: SESSION,
      encKey,
      macKey
    })
    const out = decryptVaultTransfer({ ...enc, sessionId: SESSION, encKey, macKey })
    expect(out.vaults.map((v) => v.vaultUuid)).toEqual(['v-a', 'v-b', 'v-c'])
    expect(out.vaults[1].encryptedName).toBeUndefined()
    expect(out.vaults[2].encryptedName).toBeUndefined()
    expect(await openTransferredNames(out.vaults, masterKey)).toEqual([null, null, null])
  })

  it('rejects a tampered confirm', () => {
    const { encKey, macKey } = keys()
    const enc = encryptVaultTransfer({ transfer, sessionId: SESSION, encKey, macKey })
    expect(() =>
      decryptVaultTransfer({
        ...enc,
        // oxlint-disable-next-line import/no-named-as-default-member -- default import required: tests vi.mock libsodium-wrappers-sumo with only a default export
        vaultTransferConfirm: sodium.to_base64(
          sodium.randombytes_buf(32),
          // oxlint-disable-next-line import/no-named-as-default-member -- default import required: tests vi.mock libsodium-wrappers-sumo with only a default export
          sodium.base64_variants.ORIGINAL
        ),
        sessionId: SESSION,
        encKey,
        macKey
      })
    ).toThrow(/confirmation failed/i)
  })
})
