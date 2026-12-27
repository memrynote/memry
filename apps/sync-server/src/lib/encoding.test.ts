import { describe, it, expect } from 'vitest'

import { AppError, ErrorCodes } from '../lib/errors'

import {
  importEd25519PublicKey,
  safeBase64Decode,
  safeBase64Encode,
  verifyEd25519,
  verifyEd25519WithKey
} from './encoding'

const exportRawPublicKey = async (publicKey: CryptoKey): Promise<string> =>
  Buffer.from(
    await (crypto.subtle.exportKey as (format: string, key: CryptoKey) => Promise<ArrayBuffer>)(
      'raw',
      publicKey
    )
  ).toString('base64')

const generateEd25519KeyPair = async (): Promise<{
  publicKeyBase64: string
  privateKey: CryptoKey
}> => {
  const keyPair = (await crypto.subtle.generateKey({ name: 'Ed25519' }, true, [
    'sign',
    'verify'
  ])) as CryptoKeyPair
  return {
    publicKeyBase64: await exportRawPublicKey(keyPair.publicKey),
    privateKey: keyPair.privateKey
  }
}

// ============================================================================
// Tests: safeBase64Decode
// ============================================================================

describe('safeBase64Decode', () => {
  it('should decode valid base64 to correct bytes', () => {
    const input = btoa('hello')
    const result = safeBase64Decode(input)

    expect(result).toBeInstanceOf(Uint8Array)
    expect(Array.from(result)).toEqual([104, 101, 108, 108, 111])
  })

  it('should return empty Uint8Array for empty string', () => {
    const result = safeBase64Decode('')

    expect(result).toBeInstanceOf(Uint8Array)
    expect(result.length).toBe(0)
  })

  it('matches Buffer base64 decoding across mod-3 lengths, 1 MiB, all 256 byte values, unpadded, and whitespace inputs', () => {
    const lengths = [1, 2, 3, 4, 5, 6, 7, 15, 16, 17, 1023, 1024, 1025, 1024 * 1024]
    for (const length of lengths) {
      const expected = new Uint8Array(length)
      for (let i = 0; i < length; i++) {
        expected[i] = (i * 131 + 17) & 0xff
      }
      const b64 = Buffer.from(expected).toString('base64')
      const decoded = safeBase64Decode(b64)
      expect(Buffer.compare(decoded, expected)).toBe(0)
    }

    const allBytes = new Uint8Array(256)
    for (let i = 0; i < 256; i++) allBytes[i] = i
    const allB64 = Buffer.from(allBytes).toString('base64')
    expect(Buffer.compare(safeBase64Decode(allB64), allBytes)).toBe(0)

    // Missing trailing padding (= and ==) and WHATWG ASCII whitespace match atob()
    expect(safeBase64Decode('TQ')).toEqual(new Uint8Array([0x4d]))
    expect(safeBase64Decode('TWE')).toEqual(new Uint8Array([0x4d, 0x61]))
    expect(safeBase64Decode('  TW\tFu\r\n ')).toEqual(new Uint8Array([0x4d, 0x61, 0x6e]))
  })

  it.each([
    ['non-base64 punctuation', '!!!invalid!!!'],
    ['URL-safe alphabet (- and _)', 'ab-_'],
    ['invalid length mod 4 === 1', 'abcde'],
    ['excess padding', '==='],
    ['misplaced padding', 'ab=c']
  ])('should throw AppError VALIDATION_ERROR on %s', (_label, invalid) => {
    expect(() => safeBase64Decode(invalid)).toThrow(AppError)

    let e: unknown
    try {
      safeBase64Decode(invalid)
    } catch (thrown) {
      e = thrown
    }
    expect((e as AppError).code).toBe(ErrorCodes.VALIDATION_ERROR)
    expect((e as AppError).statusCode).toBe(400)
    expect((e as AppError).message).toBe('Malformed base64 input')
  })
})

// ============================================================================
// Tests: safeBase64Encode
// ============================================================================

describe('safeBase64Encode', () => {
  it('encodes empty inputs to empty string', () => {
    expect(safeBase64Encode(new Uint8Array(0))).toBe('')
    expect(safeBase64Encode(new ArrayBuffer(0))).toBe('')
    expect(safeBase64Encode([])).toBe('')
  })

  it('matches Buffer base64 encoding and round-trips across mod-3 lengths, all 256 bytes, and 1 MiB', () => {
    const lengths = [1, 2, 3, 4, 5, 6, 7, 15, 16, 17, 1023, 1024, 1025, 1024 * 1024]
    for (const length of lengths) {
      const bytes = new Uint8Array(length)
      for (let i = 0; i < length; i++) {
        bytes[i] = (i * 97 + 29) & 0xff
      }
      const encoded = safeBase64Encode(bytes)
      expect(encoded).toBe(Buffer.from(bytes).toString('base64'))
      expect(Buffer.compare(safeBase64Decode(encoded), bytes)).toBe(0)
    }

    const allBytes = new Uint8Array(256)
    for (let i = 0; i < 256; i++) allBytes[i] = i
    const encodedAll = safeBase64Encode(allBytes)
    expect(encodedAll).toBe(Buffer.from(allBytes).toString('base64'))
    expect(Buffer.compare(safeBase64Decode(encodedAll), allBytes)).toBe(0)
  })

  it('respects byteOffset and byteLength on Uint8Array subarrays and supports ArrayBuffer and ArrayLike inputs', () => {
    const backing = new Uint8Array(64)
    backing.fill(0xaa)
    for (let i = 0; i < 19; i++) {
      backing[11 + i] = i + 1
    }

    // Cover all three mod-3 subarray lengths plus an empty subarray at non-zero offset
    for (const sliceLen of [0, 1, 2, 3, 17, 18, 19]) {
      const sub = backing.subarray(11, 11 + sliceLen)
      expect(sub.byteOffset).toBe(11)
      expect(safeBase64Encode(sub)).toBe(
        Buffer.from(backing.buffer, sub.byteOffset, sub.byteLength).toString('base64')
      )
    }

    // ArrayBuffer input
    const ab = new Uint8Array([0x4d, 0x61, 0x6e, 0x21]).buffer
    expect(safeBase64Encode(ab)).toBe(Buffer.from(ab).toString('base64'))

    // Non-Uint8Array ArrayLike<number> preserves Uint8Array.from clamping/wrapping
    const arr = [0, 1, 127, 128, 255, 256, -1]
    expect(safeBase64Encode(arr)).toBe(Buffer.from(Uint8Array.from(arr)).toString('base64'))
  })
})

// ============================================================================
// Tests: verifyEd25519 / importEd25519PublicKey / verifyEd25519WithKey
// ============================================================================

describe('verifyEd25519', () => {
  it('should throw on malformed base64 public key', async () => {
    const badKey = '!!!not-base64!!!'
    const validSig = btoa('signature-bytes')
    const payload = new Uint8Array([1, 2, 3])

    await expect(verifyEd25519(badKey, validSig, payload)).rejects.toThrow(AppError)

    let e: unknown
    try {
      await verifyEd25519(badKey, validSig, payload)
    } catch (thrown) {
      e = thrown
    }
    expect((e as AppError).code).toBe(ErrorCodes.VALIDATION_ERROR)
  })

  it('should throw on malformed base64 signature', async () => {
    const validKey = btoa('some-key-bytes')
    const badSig = '!!!not-base64!!!'
    const payload = new Uint8Array([1, 2, 3])

    await expect(verifyEd25519(validKey, badSig, payload)).rejects.toThrow(AppError)

    let e: unknown
    try {
      await verifyEd25519(validKey, badSig, payload)
    } catch (thrown) {
      e = thrown
    }
    expect((e as AppError).code).toBe(ErrorCodes.VALIDATION_ERROR)
  })

  it('verifies valid signatures and rejects tampered payloads or wrong-length keys/signatures across both helpers', async () => {
    const { publicKeyBase64, privateKey } = await generateEd25519KeyPair()
    const payload = new TextEncoder().encode('sync-payload-1')
    const sigBytes = new Uint8Array(await crypto.subtle.sign('Ed25519', privateKey, payload))
    const sigBase64 = safeBase64Encode(sigBytes)

    // Pre-imported CryptoKey path accepts both Uint8Array and base64 signatures
    const imported = await importEd25519PublicKey(publicKeyBase64)
    expect(await verifyEd25519WithKey(imported, sigBytes, payload)).toBe(true)
    expect(await verifyEd25519WithKey(imported, sigBase64, payload)).toBe(true)
    expect(await verifyEd25519(publicKeyBase64, sigBase64, payload)).toBe(true)

    // Subarray sigBytes with non-zero byteOffset
    const paddedSig = new Uint8Array(80)
    paddedSig.fill(0xff)
    paddedSig.set(sigBytes, 7)
    expect(await verifyEd25519WithKey(imported, paddedSig.subarray(7, 7 + 64), payload)).toBe(true)

    // Tampered payload fails
    const tampered = new Uint8Array(payload)
    tampered[0] ^= 0x01
    expect(await verifyEd25519WithKey(imported, sigBytes, tampered)).toBe(false)
    expect(await verifyEd25519(publicKeyBase64, sigBase64, tampered)).toBe(false)

    // Wrong signature length returns false without throwing
    expect(await verifyEd25519WithKey(imported, sigBytes.subarray(0, 63), payload)).toBe(false)
    expect(
      await verifyEd25519(publicKeyBase64, safeBase64Encode(sigBytes.subarray(0, 63)), payload)
    ).toBe(false)

    // Wrong public key length throws VALIDATION_ERROR
    const shortKey = safeBase64Encode(new Uint8Array(31))
    await expect(importEd25519PublicKey(shortKey)).rejects.toMatchObject({
      code: ErrorCodes.VALIDATION_ERROR,
      statusCode: 400
    })
  })
})
