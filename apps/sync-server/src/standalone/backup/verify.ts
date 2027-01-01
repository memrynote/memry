import { join } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import { z } from 'zod'
import type { SelfHostedIdentity } from '@memry/contracts/self-hosted'
import {
  generateAttachmentChunkKey,
  generateBlobKey,
  generateCrdtKey,
  generateCrdtSnapshotKey,
  generateItemBlobKey
} from '../../services/blob'
import { openDirectory } from '../objects/directory'
import { metadata, verify, type Metadata } from '../objects/format'
import { readKey } from '../owner/store'

const chunkList = z.array(
  z.object({ h: z.string().regex(/^[a-f0-9]{64}$/), b: z.int().positive() })
)
const manifest = z.object({
  signerDeviceId: z.string(),
  receipt: z.object({ version: z.literal(1), chunks: chunkList.min(1) }).optional()
})

export async function verifyState(root: string, db: DatabaseSync, identity: SelfHostedIdentity) {
  const owner = db.prepare('SELECT id FROM users').get()?.id
  if (typeof owner !== 'string') throw new Error('Missing owner')
  readKey(db, owner)
  const authority = db.prepare('SELECT instance_id, generation FROM private_authority').get()
  if (
    authority?.instance_id !== identity.instanceId ||
    authority.generation !== identity.generation ||
    db.prepare('SELECT 1 FROM upload_sessions WHERE r2_key IS NOT NULL LIMIT 1').get() ||
    db.prepare('SELECT 1 FROM pack_index LIMIT 1').get() ||
    db
      .prepare(`SELECT 1 FROM crdt_updates u WHERE NOT EXISTS
      (SELECT 1 FROM devices d WHERE d.user_id = u.user_id AND d.id = u.signer_device_id)
      LIMIT 1`)
      .get()
  )
    throw new Error('Incomplete or unsupported state')

  const { directory, secret } = await openDirectory(join(root, 'objects'), true)
  await using files = directory
  const objects = new Map<string, Metadata>()
  const signer = db.prepare('SELECT 1 FROM devices WHERE user_id = ? AND id = ?')
  const published = []
  for await (const name of files.names()) {
    await using file = await files.read(name)
    if (!file) throw new Error('Missing object')
    const meta = await metadata(file, name, secret)
    await verify(file, meta)
    if (!meta.key.startsWith(owner + '/vaults/'))
      throw new Error('Foreign object or pending deletion')
    objects.set(meta.key, meta)
    const match = /^[^/]+\/vaults\/([^/]+)\/attachments\/.+\/manifest$/s.exec(meta.key)
    if (match) {
      const bytes = (await file.readFile()).subarray(0, meta.size)
      const entry = manifest.parse(JSON.parse(bytes.toString('utf8')))
      if (!signer.get(owner, entry.signerDeviceId)) throw new Error('Unknown attachment signer')
      if (entry.receipt) published.push({ vault: match[1], chunks: entry.receipt.chunks })
    }
  }
  for (const row of db
    .prepare(`SELECT user_id, vault_id, item_type, item_id, blob_key, content_hash, size_bytes, signer_device_id
    FROM sync_items WHERE deleted_at IS NULL OR blob_key <> ''`)
    .iterate()) {
    const vault = String(row.vault_id)
    const type = String(row.item_type)
    const id = String(row.item_id)
    const key = row.blob_key
    const object = objects.get(String(key))
    if (
      row.user_id !== owner ||
      !object ||
      object.size !== row.size_bytes ||
      object.etag !== row.content_hash ||
      !signer.get(owner, row.signer_device_id) ||
      // Before items-v3, typed and untyped keys did not include the payload hash.
      (key !== generateItemBlobKey(owner, type, id, vault, object.etag) &&
        key !== `${owner}/vaults/${vault}/items-v2/${type}/${id}` &&
        key !== generateBlobKey(owner, id, vault))
    )
      throw new Error('Missing or mismatched record')
  }
  for (const row of db
    .prepare(`SELECT user_id, vault_id, note_id, revision, blob_key, size_bytes, signer_device_id
    FROM crdt_snapshots`)
    .iterate()) {
    const vault = String(row.vault_id)
    const note = String(row.note_id)
    const key = row.blob_key
    if (
      row.user_id !== owner ||
      (key !== generateCrdtKey(owner, note, vault) &&
        (!row.revision ||
          key !== generateCrdtSnapshotKey(owner, note, vault, String(row.revision)))) ||
      objects.get(key)?.size !== row.size_bytes ||
      !signer.get(owner, row.signer_device_id)
    )
      throw new Error('Missing or mismatched snapshot')
  }
  const ledger = new Map<string, number>()
  for (const row of db
    .prepare('SELECT vault_id, hash, size_bytes, r2_key FROM blob_chunks')
    .iterate()) {
    const key = generateAttachmentChunkKey(owner, String(row.vault_id), String(row.hash))
    const object = objects.get(key)
    if (key !== row.r2_key || !object || object.etag !== row.hash || object.size !== row.size_bytes)
      throw new Error('Missing or mismatched chunk')
    ledger.set(key, object.size)
  }
  for (const row of db.prepare('SELECT vault_id, uploaded_chunks FROM upload_sessions').iterate()) {
    published.push({
      vault: String(row.vault_id),
      chunks: chunkList.parse(JSON.parse(String(row.uploaded_chunks)))
    })
  }
  for (const { vault, chunks } of published) {
    for (const { h, b } of chunks) {
      if (ledger.get(generateAttachmentChunkKey(owner, vault, h)) !== b)
        throw new Error('Incomplete attachment')
    }
  }
  for (const row of db
    .prepare('SELECT vault_id, chunk_hash FROM attachment_chunk_holds')
    .iterate()) {
    if (
      !ledger.has(generateAttachmentChunkKey(owner, String(row.vault_id), String(row.chunk_hash)))
    )
      throw new Error('Missing held chunk')
  }
}
