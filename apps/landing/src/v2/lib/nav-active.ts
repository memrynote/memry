import { PRODUCT_APPS, PRODUCT_FEATURES, type ProductItem } from '../data/product-menu'

const ALL_PRODUCT_ITEMS: readonly ProductItem[] = [...PRODUCT_FEATURES, ...PRODUCT_APPS]

function normalizePath(pathname: string): string {
  return pathname.length > 1 ? pathname.replace(/\/+$/, '') : pathname
}

export function isNavDestinationActive(to: string, pathname: string, hash = ''): boolean {
  if (to.startsWith('https://') || to.startsWith('http://')) return false

  const normalized = normalizePath(pathname)
  const hashIndex = to.indexOf('#')
  if (hashIndex !== -1) {
    const targetPath = normalizePath(to.slice(0, hashIndex))
    const targetHash = to.slice(hashIndex)
    return normalized === targetPath && hash === targetHash
  }

  const targetPath = normalizePath(to)
  if (normalized === targetPath) return true
  if (targetPath === '/blog') return normalized.startsWith('/blog/')
  if (targetPath === '/compare') return normalized.endsWith('-alternative')
  return false
}

export function findActiveProductItem(pathname: string): ProductItem | null {
  for (const item of ALL_PRODUCT_ITEMS) {
    if (item.to !== null && isNavDestinationActive(item.to, pathname)) return item
  }
  for (const item of ALL_PRODUCT_ITEMS) {
    if ('related' in item && isNavDestinationActive(item.related.to, pathname)) return item
  }
  return null
}
