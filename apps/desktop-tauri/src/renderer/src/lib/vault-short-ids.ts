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
