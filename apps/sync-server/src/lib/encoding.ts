import { AppError, ErrorCodes } from './errors'

const BASE64_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'
const BASE64_CODES = new Uint8Array(64)
for (let i = 0; i < 64; i++) {
  BASE64_CODES[i] = BASE64_ALPHABET.charCodeAt(i)
}
const BASE64_PAD_CODE = 61 // '='
const asciiDecoder = new TextDecoder('ascii')

export const safeBase64Decode = (input: string): Uint8Array => {
  let binary: string
  try {
    binary = atob(input)
  } catch {
    throw new AppError(ErrorCodes.VALIDATION_ERROR, 'Malformed base64 input', 400)
  }
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i)
  }
  return bytes
}

export const safeBase64Encode = (input: ArrayBuffer | ArrayLike<number>): string => {
  const bytes =
    input instanceof Uint8Array
      ? input
      : input instanceof ArrayBuffer
        ? new Uint8Array(input)
        : Uint8Array.from(input)
  const len = bytes.length
  if (len === 0) return ''

  const fullLen = len - (len % 3)
  const out = new Uint8Array(Math.ceil(len / 3) * 4)
  let o = 0
  for (let i = 0; i < fullLen; i += 3) {
    const triple = (bytes[i] << 16) | (bytes[i + 1] << 8) | bytes[i + 2]
    out[o++] = BASE64_CODES[triple >>> 18]
    out[o++] = BASE64_CODES[(triple >>> 12) & 0x3f]
    out[o++] = BASE64_CODES[(triple >>> 6) & 0x3f]
    out[o++] = BASE64_CODES[triple & 0x3f]
  }
  const rem = len - fullLen
  if (rem === 1) {
    const b0 = bytes[fullLen]
    out[o++] = BASE64_CODES[b0 >>> 2]
    out[o++] = BASE64_CODES[(b0 & 0x03) << 4]
    out[o++] = BASE64_PAD_CODE
    out[o] = BASE64_PAD_CODE
  } else if (rem === 2) {
    const b0 = bytes[fullLen]
    const b1 = bytes[fullLen + 1]
    out[o++] = BASE64_CODES[b0 >>> 2]
    out[o++] = BASE64_CODES[((b0 & 0x03) << 4) | (b1 >>> 4)]
    out[o++] = BASE64_CODES[(b1 & 0x0f) << 2]
    out[o] = BASE64_PAD_CODE
  }
  return asciiDecoder.decode(out)
}

const ED25519_PUBLIC_KEY_BYTES = 32
const ED25519_SIGNATURE_BYTES = 64

const importEd25519KeyBytes = (keyBytes: Uint8Array): Promise<CryptoKey> =>
  crypto.subtle.importKey('raw', keyBytes, { name: 'Ed25519', namedCurve: 'Ed25519' }, false, [
    'verify'
  ])

export const importEd25519PublicKey = async (publicKeyBase64: string): Promise<CryptoKey> => {
  const keyBytes = safeBase64Decode(publicKeyBase64)
  if (keyBytes.length !== ED25519_PUBLIC_KEY_BYTES) {
    throw new AppError(ErrorCodes.VALIDATION_ERROR, 'Invalid Ed25519 public key length', 400)
  }
  return importEd25519KeyBytes(keyBytes)
}

export const verifyEd25519WithKey = async (
  publicKey: CryptoKey,
  signature: string | Uint8Array,
  payload: Uint8Array
): Promise<boolean> => {
  const sigBytes = typeof signature === 'string' ? safeBase64Decode(signature) : signature
  if (sigBytes.length !== ED25519_SIGNATURE_BYTES) {
    return false
  }
  return crypto.subtle.verify('Ed25519', publicKey, sigBytes, payload)
}

export const verifyEd25519 = async (
  publicKeyBase64: string,
  signatureBase64: string,
  payload: Uint8Array
): Promise<boolean> => {
  const keyBytes = safeBase64Decode(publicKeyBase64)
  const sigBytes = safeBase64Decode(signatureBase64)

  if (keyBytes.length !== ED25519_PUBLIC_KEY_BYTES) {
    throw new AppError(ErrorCodes.VALIDATION_ERROR, 'Invalid Ed25519 public key length', 400)
  }
  if (sigBytes.length !== ED25519_SIGNATURE_BYTES) {
    return false
  }

  const cryptoKey = await importEd25519KeyBytes(keyBytes)
  return crypto.subtle.verify('Ed25519', cryptoKey, sigBytes, payload)
}
