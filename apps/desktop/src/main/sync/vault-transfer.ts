import sodium from 'libsodium-wrappers-sumo'
import { z } from 'zod'

import { KEY_DERIVATION_CONTEXTS } from '@memry/contracts/crypto'

import type { DataDb } from '../database/types'
import {
  computeVaultTransferConfirm,
  constantTimeEqual,
  decrypt,
  encrypt,
  secureCleanup
} from '../crypto'
import { deriveKey } from '../crypto/keys'
import { getOrCreateVaultUuid } from '../agent/storage/vault-id'
import { decryptVaultName } from './vault-name-crypto'

const VAULT_TRANSFER_VERSION = 1 as const
const VAULT_TRANSFER_AAD_PREFIX = 'vault-transfer-v1'

// The name travels as the server holds it, sealed under the vault key (chapter 04 §4.15), within
// the server's caps (`apps/sync-server/src/routes/sync.ts:104-105`). A bad one reads as absent:
// it only labels the picker, and a hard-fail block must not fail the link over it (§3.10).
const VaultTransferEntrySchema = z.object({
  vaultUuid: z.string().min(1),
  itemCount: z.number().int().nonnegative().optional(),
  createdAt: z.number().int().nonnegative().optional(),
  encryptedName: z.string().min(1).max(2048).optional().catch(undefined),
  nameNonce: z.string().min(1).max(128).optional().catch(undefined)
})

const VaultTransferSchema = z.object({
  version: z.literal(VAULT_TRANSFER_VERSION),
  vaults: z.array(VaultTransferEntrySchema).min(1)
})

export type VaultTransfer = z.infer<typeof VaultTransferSchema>

export interface EncryptedVaultTransfer {
  encryptedVaultTransfer: string
  encryptedVaultTransferNonce: string
  vaultTransferConfirm: string
  vaultTransferVersion: typeof VAULT_TRANSFER_VERSION
}

const encodeBase64 = (input: Uint8Array): string =>
  // oxlint-disable-next-line import/no-named-as-default-member -- default import required: tests vi.mock libsodium-wrappers-sumo with only a default export
  sodium.to_base64(input, sodium.base64_variants.ORIGINAL)

const decodeBase64 = (input: string): Uint8Array =>
  // oxlint-disable-next-line import/no-named-as-default-member -- default import required: tests vi.mock libsodium-wrappers-sumo with only a default export
  sodium.from_base64(input, sodium.base64_variants.ORIGINAL)

const buildAad = (sessionId: string): Uint8Array =>
  new TextEncoder().encode(`${VAULT_TRANSFER_AAD_PREFIX}:${sessionId}`)

/** Phase 1: the initiator's single current vault. Phase 2 enriches this list. */
export function collectVaultTransfer(db: DataDb): VaultTransfer {
  return {
    version: VAULT_TRANSFER_VERSION,
    vaults: [{ vaultUuid: getOrCreateVaultUuid(db) }]
  }
}

export interface ServerVaultSummary {
  vaultUuid: string
  itemCount?: number
  createdAt?: number | null
  encryptedName?: string | null
  nameNonce?: string | null
}

/** Phase 2: build a transfer from the account's full server vault list. */
export function buildVaultTransfer(vaults: ServerVaultSummary[]): VaultTransfer {
  return {
    version: VAULT_TRANSFER_VERSION,
    vaults: vaults.map((v) => ({
      vaultUuid: v.vaultUuid,
      ...(v.itemCount !== undefined && { itemCount: v.itemCount }),
      ...(v.createdAt != null && { createdAt: v.createdAt }),
      ...(v.encryptedName &&
        v.nameNonce && { encryptedName: v.encryptedName, nameNonce: v.nameNonce })
    }))
  }
}

/**
 * Each row's sealed name, opened with the account's master key (§3.10); null when the approver
 * sent none or it does not open. Never logged: a name is user content.
 */
export async function openTransferredNames(
  vaults: VaultTransfer['vaults'],
  masterKey: Uint8Array
): Promise<Array<string | null>> {
  const nameKey = await deriveKey(masterKey, KEY_DERIVATION_CONTEXTS.VAULT_KEY, 32)
  try {
    return vaults.map((v) =>
      v.encryptedName && v.nameNonce
        ? decryptVaultName(v.encryptedName, v.nameNonce, nameKey, v.vaultUuid)
        : null
    )
  } finally {
    secureCleanup(nameKey)
  }
}

export function encryptVaultTransfer(input: {
  transfer: VaultTransfer
  sessionId: string
  encKey: Uint8Array
  macKey: Uint8Array
}): EncryptedVaultTransfer {
  const plaintext = new TextEncoder().encode(JSON.stringify(input.transfer))
  const aad = buildAad(input.sessionId)
  const { ciphertext, nonce } = encrypt(plaintext, input.encKey, aad)
  const encryptedVaultTransfer = encodeBase64(ciphertext)
  const vaultTransferConfirm = encodeBase64(
    computeVaultTransferConfirm(input.macKey, input.sessionId, encryptedVaultTransfer)
  )

  return {
    encryptedVaultTransfer,
    encryptedVaultTransferNonce: encodeBase64(nonce),
    vaultTransferConfirm,
    vaultTransferVersion: VAULT_TRANSFER_VERSION
  }
}

export function decryptVaultTransfer(input: {
  encryptedVaultTransfer: string
  encryptedVaultTransferNonce: string
  vaultTransferConfirm: string
  vaultTransferVersion: number
  sessionId: string
  encKey: Uint8Array
  macKey: Uint8Array
}): VaultTransfer {
  if (input.vaultTransferVersion !== VAULT_TRANSFER_VERSION) {
    throw new Error(`Unsupported vault transfer version: ${input.vaultTransferVersion}`)
  }

  const expectedConfirm = computeVaultTransferConfirm(
    input.macKey,
    input.sessionId,
    input.encryptedVaultTransfer
  )
  const receivedConfirm = decodeBase64(input.vaultTransferConfirm)
  if (!constantTimeEqual(expectedConfirm, receivedConfirm)) {
    throw new Error('Vault transfer confirmation failed')
  }

  const aad = buildAad(input.sessionId)
  const plaintext = decrypt(
    decodeBase64(input.encryptedVaultTransfer),
    decodeBase64(input.encryptedVaultTransferNonce),
    input.encKey,
    aad
  )

  return VaultTransferSchema.parse(JSON.parse(new TextDecoder().decode(plaintext)) as unknown)
}
