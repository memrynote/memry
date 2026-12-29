import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto'
import type { FileHandle } from 'node:fs/promises'

// The largest shared writer is a 32 MiB pack. HTTP routes enforce tighter budgets.
export const MAX_BYTES = 32 * 1024 * 1024
export const MAX_KEY_BYTES = 1024
const BLOCK = 64 * 1024
const NONCE = 12
const TAG = 16
const FIELDS = 4 + 8 + 32

export interface Metadata {
  key: string
  size: number
  uploaded: Date
  etag: string
}

export function objectName(key: string) {
  if (!key || Buffer.byteLength(key) > MAX_KEY_BYTES || key.includes('\0') || !key.isWellFormed()) {
    throw new TypeError('Invalid object key')
  }
  // Only the vault prefix is routing syntax. The suffix can contain a literal property or folder name.
  const scope = key.match(/^[^/]+\/vaults\/[^/]+\//)?.[0] ?? key
  if (
    scope.startsWith('/') ||
    scope.includes('\\') ||
    scope.split('/').some((part) => part === '..' || part === '.')
  ) {
    throw new TypeError('Invalid object key')
  }
  return 'v1-' + createHash('sha256').update(key).digest('hex')
}

// v1: payload | nonce | tag | sealed (u32 size, u64 Unix ms, SHA-256, UTF-8 key) | u16 trailer length.
// Prefix deletion needs the logical key, which can include a folder name.
export function trailer(meta: Metadata, secret: Buffer) {
  const fields = Buffer.alloc(FIELDS)
  fields.writeUInt32BE(meta.size)
  fields.writeBigUInt64BE(BigInt(meta.uploaded.getTime()), 4)
  fields.write(meta.etag, 12, 'hex')
  const nonce = randomBytes(NONCE)
  const cipher = createCipheriv('aes-256-gcm', secret, nonce)
  const sealed = Buffer.concat([cipher.update(fields), cipher.update(meta.key), cipher.final()])
  const size = Buffer.alloc(2)
  size.writeUInt16BE(NONCE + TAG + sealed.length)
  return Buffer.concat([nonce, cipher.getAuthTag(), sealed, size])
}

async function readExactly(file: FileHandle, position: number, length: number) {
  const out = Buffer.alloc(length)
  let offset = 0
  while (offset < length) {
    const { bytesRead } = await file.read(out, offset, length - offset, position + offset)
    if (!bytesRead) throw new Error('Incomplete object')
    offset += bytesRead
  }
  return out
}

export async function metadata(file: FileHandle, name: string, secret: Buffer): Promise<Metadata> {
  const { size } = await file.stat()
  if (size < 2) throw new Error('Incomplete object')
  const length = (await readExactly(file, size - 2, 2)).readUInt16BE()
  const start = size - length - 2
  const keyBytes = length - NONCE - TAG - FIELDS
  if (keyBytes < 1 || keyBytes > MAX_KEY_BYTES || start < 0 || start > MAX_BYTES) {
    throw new Error('Invalid object size')
  }
  const tail = await readExactly(file, start, length)
  const cipher = createDecipheriv('aes-256-gcm', secret, tail.subarray(0, NONCE))
  cipher.setAuthTag(tail.subarray(NONCE, NONCE + TAG))
  const data = Buffer.concat([cipher.update(tail.subarray(NONCE + TAG)), cipher.final()])
  const key = data.toString('utf8', FIELDS)
  if (objectName(key) !== name || data.readUInt32BE() !== start) throw new Error('Object mismatch')
  return {
    key,
    size: start,
    uploaded: new Date(Number(data.readBigUInt64BE(4))),
    etag: data.toString('hex', 12, FIELDS)
  }
}

export async function verify(file: FileHandle, meta: Metadata) {
  const hash = createHash('sha256')
  for (let i = 0; i < meta.size; i += BLOCK) {
    hash.update(await readExactly(file, i, Math.min(BLOCK, meta.size - i)))
  }
  if (hash.digest('hex') !== meta.etag) throw new Error('Object checksum mismatch')
}

export function readBody(file: FileHandle, offset: number, length: number) {
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        const count = Math.min(BLOCK, length)
        if (count) {
          controller.enqueue(await readExactly(file, offset, count))
          offset += count
          length -= count
        }
        if (!length) {
          await file.close()
          controller.close()
        }
      } catch (error) {
        await file.close()
        throw error
      }
    },
    cancel: () => file.close()
  })
}
