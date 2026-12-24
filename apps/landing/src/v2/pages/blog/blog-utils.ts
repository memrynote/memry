import type { BlogPost, BlogSection } from '@/lib/blog'

export type BlogBadgeTone = 'sage' | 'mint' | 'sky' | 'rose' | 'stone'

export interface BlogTocEntry {
  readonly id: string
  readonly label: string
}

export function getBlogCategoryTone(category: string): BlogBadgeTone {
  switch (category) {
    case 'Philosophy & Workflows':
      return 'sage'
    case 'Security & Cryptography':
      return 'mint'
    case 'Architecture & Engineering':
      return 'sky'
    case 'Guides & Migration':
      return 'rose'
    default:
      return 'stone'
  }
}

export function getSectionSlug(section: BlogSection): string {
  if (section.slug) return section.slug
  return section.heading
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
}

export function buildBlogToc(post: BlogPost): readonly BlogTocEntry[] {
  const entries: BlogTocEntry[] = []
  if (post.shortAnswer && post.shortAnswer.length > 0) {
    entries.push({ id: 'short-answer', label: 'The short answer' })
  }
  for (const section of post.sections) {
    entries.push({ id: getSectionSlug(section), label: section.heading })
  }
  if (post.faqs && post.faqs.length > 0) {
    entries.push({ id: 'faq', label: 'Frequently asked questions' })
  }
  if (post.takeaways.length > 0) {
    entries.push({ id: 'key-takeaways', label: 'Key takeaways' })
  }
  return entries
}
