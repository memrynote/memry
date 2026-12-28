import { z } from 'zod'

// Existing callers can omit seconds in UTC timestamps. Zod 4.6's default
// requires seconds; explicit minute precision also exports without RFC 3339 format.
export const UtcTimestampSchema = z.union([z.iso.datetime(), z.iso.datetime({ precision: -1 })])
