import type { CalendarProjectionVisualType } from '@/services/calendar-service'

import { getSpanBounds, spanDateKeys } from './date-utils'
import { VISUAL_TYPE_META, VISUAL_TYPE_ORDER } from './visual-type-meta'

const MAX_DOTS_PER_DAY = 3
const TYPE_COUNT = VISUAL_TYPE_ORDER.length
const TYPE_INDEX = new Map<CalendarProjectionVisualType, number>(
  VISUAL_TYPE_ORDER.map((type, index) => [type, index])
)
const TYPE_DOT_COLORS = VISUAL_TYPE_ORDER.map((type) => VISUAL_TYPE_META[type].dotColor)

export interface DayDotsInput {
  visualType: CalendarProjectionVisualType
  startAt: string
  endAt?: string | null
  isAllDay?: boolean
}

function recordDot(countsByDay: Map<string, Uint8Array>, key: string, typeIndex: number): void {
  let counts = countsByDay.get(key)
  if (!counts) {
    counts = new Uint8Array(TYPE_COUNT)
    countsByDay.set(key, counts)
  }
  if (counts[typeIndex] < MAX_DOTS_PER_DAY) {
    counts[typeIndex] += 1
  }
}

export function buildDayDots(items: readonly DayDotsInput[]): Record<string, string[]> {
  if (items.length === 0) return {}

  const countsByDay = new Map<string, Uint8Array>()
  // A multi-day item dots every day it covers, not just the day it starts.
  for (const entry of items) {
    const typeIndex = TYPE_INDEX.get(entry.visualType)
    if (typeIndex === undefined) continue
    const { startKey, isMultiDay } = getSpanBounds(entry)
    if (!isMultiDay) {
      recordDot(countsByDay, startKey, typeIndex)
    } else {
      for (const key of spanDateKeys(entry)) {
        recordDot(countsByDay, key, typeIndex)
      }
    }
  }

  const result: Record<string, string[]> = {}
  for (const [key, counts] of countsByDay) {
    const dots: string[] = []
    for (let rank = 0; rank < MAX_DOTS_PER_DAY && dots.length < MAX_DOTS_PER_DAY; rank++) {
      for (
        let typeIndex = 0;
        typeIndex < TYPE_COUNT && dots.length < MAX_DOTS_PER_DAY;
        typeIndex++
      ) {
        if (counts[typeIndex] > rank) {
          dots.push(TYPE_DOT_COLORS[typeIndex])
        }
      }
    }
    result[key] = dots
  }

  return result
}
