/**
 * Each vault id cut to the shortest prefix that no other id in `ids` shares, at least 8
 * characters (the folder name `memry-vault-<id>`). Two vaults can share their name, count and
 * date, and their first 8 characters, so a fixed cut can label two rows alike (#7376, #7418).
 */
export const shortVaultIds = (ids: string[]): Map<string, string> =>
  new Map(
    ids.map((id) => {
      let length = 8
      while (
        length < id.length &&
        ids.some((other) => other !== id && other.startsWith(id.slice(0, length)))
      ) {
        length++
      }
      return [id, id.slice(0, length)]
    })
  )

/**
 * The short id of each vault in a list whose name (or missing name) another vault in the list
 * shares, keyed by vault id. Two phones both name their vault "iPhone"; a row with a unique name
 * gets no entry and shows its name alone (#7418).
 */
export const sharedNameVaultIds = (
  vaults: readonly { vaultUuid: string; name: string | null }[]
): Map<string, string> => {
  const names = vaults.map((vault) => vault.name)
  const ids = shortVaultIds(vaults.map((vault) => vault.vaultUuid))
  return new Map(
    [...ids].filter((_, index) => names.indexOf(names[index]) !== names.lastIndexOf(names[index]))
  )
}
