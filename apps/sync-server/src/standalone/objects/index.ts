import { createHash } from 'node:crypto'
import { openDirectory, type Directory } from './directory'
import {
  MAX_BYTES,
  MAX_KEY_BYTES,
  metadata,
  objectName,
  readBody,
  trailer,
  verify,
  type Metadata
} from './format'

function describe(meta: Metadata) {
  const digest = Uint8Array.from(Buffer.from(meta.etag, 'hex'))
  return {
    ...meta,
    version: meta.etag,
    httpEtag: `"${meta.etag}"`,
    checksums: { sha256: digest.buffer, toJSON: () => ({ sha256: meta.etag }) },
    storageClass: 'Standard',
    writeHttpMetadata: () => {}
  } satisfies R2Object
}

function compare(a: Metadata, b: Metadata) {
  return Buffer.compare(Buffer.from(a.key), Buffer.from(b.key))
}

function matches(condition: R2Conditional | Headers, current: Metadata | null) {
  if (condition instanceof Headers || condition.uploadedAfter || condition.uploadedBefore) {
    throw new TypeError('Only ETag conditions are supported')
  }
  const equal = (etag: string) => current !== null && (etag === '*' || current.etag === etag)
  return (
    (condition.etagMatches === undefined || equal(condition.etagMatches)) &&
    (condition.etagDoesNotMatch === undefined || !equal(condition.etagDoesNotMatch))
  )
}

function slice(range: R2Range | Headers, size: number) {
  if (range instanceof Headers) throw new TypeError('Expected a byte range')
  const suffix = 'suffix' in range
  const offset = suffix ? Math.max(0, size - range.suffix) : (range.offset ?? 0)
  const length = suffix ? range.suffix : (range.length ?? size - offset)
  if (
    !Number.isSafeInteger(offset) ||
    offset < 0 ||
    offset >= size ||
    !Number.isSafeInteger(length) ||
    length <= 0
  )
    throw new RangeError('Invalid object range')
  return { offset, length: Math.min(length, size - offset) }
}

type Payload = Parameters<R2Bucket['put']>[1]

function checksum(input: NonNullable<R2PutOptions['sha256']>) {
  if (typeof input === 'string') return input.toLowerCase()
  if (ArrayBuffer.isView(input)) {
    return Buffer.from(input.buffer, input.byteOffset, input.byteLength).toString('hex')
  }
  return Buffer.from(input).toString('hex')
}

function bytes(value: Payload) {
  if (value instanceof ReadableStream) return value
  if (value instanceof Blob) return value.stream()
  if (typeof value === 'string') {
    if (Buffer.byteLength(value) > MAX_BYTES) throw new RangeError('Object exceeds size limit')
    return [Buffer.from(value)]
  }
  if (value === null) return []
  if (ArrayBuffer.isView(value))
    return [new Uint8Array(value.buffer, value.byteOffset, value.byteLength)]
  return [new Uint8Array(value)]
}

class ObjectStore implements R2Bucket, AsyncDisposable {
  constructor(
    private readonly directory: Directory,
    private readonly secret: Buffer
  ) {}

  async [Symbol.asyncDispose]() {
    await this.directory[Symbol.asyncDispose]()
  }

  async head(key: string) {
    const name = objectName(key)
    await using file = await this.directory.read(name)
    if (!file) return null
    const meta = await metadata(file, name, this.secret)
    await verify(file, meta)
    return describe(meta)
  }

  get(
    key: string,
    options: R2GetOptions & { onlyIf: R2Conditional | Headers }
  ): Promise<R2Object | null>
  get(key: string, options?: R2GetOptions): Promise<R2ObjectBody | null>
  async get(key: string, options: R2GetOptions = {}): Promise<R2ObjectBody | R2Object | null> {
    if (options.ssecKey) throw new TypeError('Unsupported storage option')
    const name = objectName(key)
    const file = await this.directory.read(name)
    if (!file) return null
    try {
      const meta = await metadata(file, name, this.secret)
      await verify(file, meta)
      if (options.onlyIf && !matches(options.onlyIf, meta)) {
        await file.close()
        return describe(meta)
      }
      const range = options.range && slice(options.range, meta.size)
      const body = readBody(file, range?.offset ?? 0, range?.length ?? meta.size)
      const response = new Response(body)
      return {
        ...describe(meta),
        range,
        body,
        get bodyUsed() {
          return response.bodyUsed
        },
        arrayBuffer: () => response.arrayBuffer(),
        bytes: () => response.bytes(),
        text: () => response.text(),
        json: <T>() => response.json<T>(),
        blob: () => response.blob()
      }
    } catch (error) {
      await file.close()
      throw error
    }
  }

  put(
    key: string,
    value: Payload,
    options: R2PutOptions & { onlyIf: R2Conditional | Headers }
  ): Promise<R2Object | null>
  put(key: string, value: Payload, options?: R2PutOptions): Promise<R2Object>
  async put(key: string, value: Payload, options: R2PutOptions = {}): Promise<R2Object | null> {
    if (Object.keys(options).some((field) => field !== 'onlyIf' && field !== 'sha256')) {
      throw new TypeError('Unsupported storage option')
    }
    const name = objectName(key)
    return this.directory.stage(
      name,
      async (file) => {
        const hash = createHash('sha256')
        let size = 0
        for await (const chunk of bytes(value)) {
          if (!(chunk instanceof Uint8Array)) throw new TypeError('Expected object bytes')
          size += chunk.byteLength
          if (size > MAX_BYTES) throw new RangeError('Object exceeds size limit')
          hash.update(chunk)
          await file.writeFile(chunk)
        }
        const etag = hash.digest('hex')
        if (options.sha256 !== undefined && checksum(options.sha256) !== etag) {
          throw new Error('Object checksum mismatch')
        }
        const meta = { key, size, uploaded: new Date(), etag }
        await file.writeFile(trailer(meta, this.secret))
        return describe(meta)
      },
      async () => {
        await using current = await this.directory.read(name)
        const existing = current && (await metadata(current, name, this.secret))
        return !options.onlyIf || matches(options.onlyIf, existing)
      }
    )
  }

  async delete(keys: string | string[]) {
    const batch = typeof keys === 'string' ? [keys] : keys
    if (batch.length > 1000) throw new RangeError('Too many keys')
    await this.directory.remove(batch.map(objectName))
  }

  async list(options: R2ListOptions = {}): Promise<R2Objects> {
    const { prefix = '', limit = 1000, cursor } = options
    if (options.delimiter || options.include || options.startAfter)
      throw new TypeError('Unsupported list option')
    if (!Number.isInteger(limit) || limit < 1 || limit > 1000)
      throw new RangeError('Invalid list limit')
    if (cursor && cursor.length > Math.ceil((MAX_KEY_BYTES * 4) / 3))
      throw new RangeError('Invalid list cursor')
    const after = Buffer.from(cursor ?? '', 'base64url')
    let page: Metadata[] = []
    for await (const name of this.directory.names()) {
      await using file = await this.directory.read(name)
      if (!file) continue
      const meta = await metadata(file, name, this.secret)
      if (!meta.key.startsWith(prefix) || Buffer.compare(Buffer.from(meta.key), after) <= 0)
        continue
      page.push(meta)
      if (page.length > limit * 2) page = page.toSorted(compare).slice(0, limit + 1)
    }
    page = page.toSorted(compare)
    const objects = page.slice(0, limit).map(describe)
    return page.length > limit
      ? {
          objects,
          truncated: true,
          cursor: Buffer.from(page[limit - 1].key).toString('base64url'),
          delimitedPrefixes: []
        }
      : { objects, truncated: false, delimitedPrefixes: [] }
  }

  async createMultipartUpload(): Promise<never> {
    throw new Error('Use proxied attachment chunks')
  }

  resumeMultipartUpload(): never {
    throw new Error('Use proxied attachment chunks')
  }
}

export async function openObjectStore(
  root: string,
  mode?: 'create' | 'open'
): Promise<R2Bucket & AsyncDisposable> {
  const { directory, secret } = await openDirectory(root, mode === 'open')
  return new ObjectStore(directory, secret)
}
