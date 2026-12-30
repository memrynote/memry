import { useEffect, useState } from 'react'
import { recordStarTotal } from './analytics'

let cachedGitHubStars: number | null = null
let pendingGitHubStars: Promise<number | null> | null = null

function loadGitHubStars(): Promise<number | null> {
  if (cachedGitHubStars !== null) return Promise.resolve(cachedGitHubStars)
  if (pendingGitHubStars !== null) return pendingGitHubStars

  pendingGitHubStars = (async () => {
    try {
      const response = await fetch('/api/github-stars')
      if (!response.ok) return null

      const data: unknown = await response.json()
      if (!data || typeof data !== 'object' || !('stars' in data)) return null

      const nextStars = data.stars
      if (typeof nextStars === 'number' && Number.isFinite(nextStars)) {
        cachedGitHubStars = nextStars
        recordStarTotal(nextStars)
        return nextStars
      }
      return null
    } catch {
      // No count is shown when the cached GitHub count is unavailable; the icon still links.
      return null
    } finally {
      pendingGitHubStars = null
    }
  })()

  return pendingGitHubStars
}

export function useStarCount() {
  const [stars, setStars] = useState<number | null>(cachedGitHubStars)

  useEffect(() => {
    let active = true

    void loadGitHubStars().then((nextStars) => {
      if (active && nextStars !== null) {
        setStars(nextStars)
      }
    })

    return () => {
      active = false
    }
  }, [])

  return stars
}
