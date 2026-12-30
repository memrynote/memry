import { clsx, type ClassValue } from 'clsx'
import { twMerge } from 'tailwind-merge'
import type { CSSProperties } from 'react'

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs))
}

/** CSS custom properties are valid style keys that CSSProperties does not list. */
export function cssVars(vars: Record<`--${string}`, string | number>): CSSProperties {
  return vars
}
