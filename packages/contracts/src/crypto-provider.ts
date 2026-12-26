/**
 * The crypto surface the sync pull and push paths need, injected by the shell.
 *
 * `associatedData` is a string because mobile bindings only accept string AD
 * (`''` means libsodium NULL); implementations encode it as UTF-8.
 */
export interface SyncCryptoProvider {
  unwrapFileKey(
    wrappedKey: Uint8Array,
    nonce: Uint8Array,
    vaultKey: Uint8Array
  ): Uint8Array | Promise<Uint8Array>
  decrypt(
    ciphertext: Uint8Array,
    nonce: Uint8Array,
    key: Uint8Array,
    associatedData?: string
  ): Uint8Array | Promise<Uint8Array>
  verifyDetached(
    signature: Uint8Array,
    message: Uint8Array,
    publicKey: Uint8Array
  ): boolean | Promise<boolean>
  /** base64 variant ORIGINAL on both shells. */
  fromBase64(value: string): Uint8Array
  toBase64(bytes: Uint8Array): string
}

/**
 * The crypto surface the push path needs, on top of `SyncCryptoProvider`.
 */
export interface SyncPushCryptoProvider extends SyncCryptoProvider {
  generateFileKey(): Uint8Array
  encrypt(
    plaintext: Uint8Array,
    key: Uint8Array,
    associatedData?: string
  ): { ciphertext: Uint8Array; nonce: Uint8Array }
  wrapFileKey(
    fileKey: Uint8Array,
    vaultKey: Uint8Array
  ): { wrappedKey: Uint8Array; nonce: Uint8Array }
  signDetached(message: Uint8Array, secretKey: Uint8Array): Uint8Array
}
