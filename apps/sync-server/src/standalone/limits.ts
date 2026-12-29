import { createHash } from 'node:crypto'
import type { AppContext } from '../types'

type Consume = NonNullable<AppContext['Variables']['consumeRateLimit']>

export function localRateLimits(db: D1Database): Consume {
  const increment = db.prepare(`
    INSERT INTO rate_limits (key, count, window_start) VALUES (?, ?, ?)
    ON CONFLICT(key) DO UPDATE SET
      count = CASE WHEN window_start < ? THEN excluded.count ELSE count + excluded.count END,
      window_start = CASE WHEN window_start < ? THEN excluded.window_start ELSE window_start END
    RETURNING count, window_start AS windowStart
  `)
  let nextSweep = 0
  return async (key, windowSeconds, cost) => {
    const now = Math.floor(Date.now() / 1000)
    if (now >= nextSweep) {
      // Retain every active window, including the longest shared bucket (one hour).
      await db
        .prepare('DELETE FROM rate_limits WHERE window_start < ?')
        .bind(now - 3600)
        .run()
      nextSweep = now + 60
    }
    const id = createHash('sha256').update(key).digest('hex')
    const cutoff = now - windowSeconds
    const result = await increment
      .bind(id, cost, now, cutoff, cutoff)
      .first<Awaited<ReturnType<Consume>>>()
    if (!result) throw new Error('Rate limit counter unavailable')
    return result
  }
}
