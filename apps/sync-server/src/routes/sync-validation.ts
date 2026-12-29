import type { Context } from 'hono'
import type { z } from 'zod'
import { AppError, ErrorCodes } from '../lib/errors'
import { logSyncValidationFailure } from '../services/sync-telemetry'
import type { AppContext } from '../types'

export const getRequestPath = (c: Context<AppContext>): string => new URL(c.req.url).pathname

export function parseTransportRequest<T>(
  schema: z.ZodType<T>,
  body: unknown,
  params: {
    transport: 'record' | 'crdt'
    endpoint: string
    label: string
  }
): T {
  const parsed = schema.safeParse(body)
  if (!parsed.success) {
    const issue = parsed.error.issues[0]?.message ?? 'validation failed'
    logSyncValidationFailure({
      transport: params.transport,
      endpoint: params.endpoint,
      issue
    })
    throw new AppError(ErrorCodes.VALIDATION_ERROR, `Invalid ${params.label}: ${issue}`, 400)
  }

  return parsed.data
}

export function logQueryValidationFailure(
  transport: 'record' | 'crdt',
  endpoint: string,
  issue: string,
  code: keyof typeof ErrorCodes = 'VALIDATION_ERROR'
): never {
  logSyncValidationFailure({ transport, endpoint, issue })
  throw new AppError(ErrorCodes[code], issue, 400)
}
