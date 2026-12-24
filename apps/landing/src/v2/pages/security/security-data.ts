import type { V2FaqItem } from '@/v2/components/V2InnerPrimitives'

export const SECURITY_PRINCIPLES = [
  {
    id: 'zero-knowledge',
    title: 'Zero knowledge',
    text: 'The sync server stores ciphertext. It holds no key that can open it.'
  },
  {
    id: 'plain-files',
    title: 'Plain files',
    text: 'Standard Markdown in a folder you pick. No proprietary format, no lock-in.'
  },
  {
    id: 'keys-on-device',
    title: 'Keys on your devices',
    text: 'Your account handles billing and devices. It cannot unlock your notes.'
  }
] as const

export const SECURITY_KEYCHAIN_ROWS = [
  { key: 'master-key', desc: 'Master key, from your recovery phrase' },
  { key: 'device-signing-key', desc: "This device's Ed25519 signing key" },
  { key: 'access-token', desc: 'Sign-in token' },
  { key: 'refresh-token', desc: 'Sign-in token' }
] as const

export const SECURITY_DISK_TOOLS = [
  { name: 'FileVault', platform: 'macOS' },
  { name: 'BitLocker', platform: 'Windows' },
  { name: 'LUKS', platform: 'Linux' }
] as const

export const SECURITY_SYNC_ITEM_ROWS = [
  { field: 'id', value: '0193f1c2-7a4e-7b1d-9c2e-5f80a1d6e3b4', muted: false },
  { field: 'type', value: 'note', muted: false },
  { field: 'size', value: '4,312 bytes', muted: false },
  { field: 'updated', value: '2026-11-24 09:41:07', muted: false },
  { field: 'signer', value: 'device 7a1e…c04f', muted: false },
  {
    field: 'data',
    value: 'x9fK2·a71Qe0·Zt4mR8·vB3n·L0wq7Y·e2Hs9c·Gk1pD·8uTz·Wm5r0·N7qa·Qe3v·pL8s·Ym2…',
    muted: true
  }
] as const

export const SECURITY_SIGNATURE_ROWS = [
  {
    title: 'Lisbon Notes.md',
    detail: 'Signature valid · signed by MacBook Air',
    valid: true
  },
  {
    title: 'Book the ferry to Cacilhas',
    detail: 'Signature valid · signed by iPhone',
    valid: true
  },
  {
    title: 'Four Thousand Weeks.md',
    detail: 'Signature does not match · not applied',
    valid: false
  }
] as const

export const SECURITY_REPO_FOLDERS = [
  { path: 'apps/desktop', desc: 'The app you download' },
  { path: 'apps/sync-server', desc: 'The server your sync talks to' },
  { path: 'crates/memry-core', desc: 'Shared core for the iPhone app' },
  { path: 'docs/protocol', desc: 'The sync protocol, chapter by chapter' }
] as const

export const SECURITY_PROTOCOL_CHAPTERS = [
  { num: '01', title: 'Identity and keys' },
  { num: '03', title: 'Device linking' },
  { num: '04', title: 'The record envelope' },
  { num: '07', title: 'CRDT updates' },
  { num: '14', title: 'Attachments' }
] as const

export const SECURITY_FAQ_ITEMS: readonly V2FaqItem[] = [
  {
    id: 'read-notes',
    question: 'Can memrynote read my notes?',
    answer:
      'No. Your notes are encrypted on your device with XChaCha20-Poly1305 before they sync, and the keys come from a 24-word recovery phrase we never receive. Item metadata lives in D1 and encrypted payloads in R2. The server can see item IDs, types, sizes, change times, tag names, and folder paths, but not what you wrote.'
  },
  {
    id: 'lost-phrase',
    question: 'What happens if I lose my recovery phrase?',
    answer:
      'While one of your devices is still signed in, you can keep working and link new devices from it. If you lose both your recovery phrase and every signed-in device, nobody can decrypt your synced data — including us. The plain Markdown files on your computer stay readable.'
  },
  {
    id: 'disk-encryption',
    question: 'Are my notes encrypted on my computer?',
    answer:
      'No. Your vault holds plain Markdown files and local SQLite databases so any editor can read your notes and nothing locks you in. Turn on your system disk encryption (FileVault on macOS, BitLocker on Windows, or LUKS on Linux) to protect files at rest on your computer.'
  },
  {
    id: 'usage-metrics',
    question: 'Can I turn off usage metrics?',
    answer:
      'Yes. Anonymous usage metrics and redacted crash reports are sent to PostHog by default so we can fix what breaks, and they never include note content, titles, file paths, or search queries. One switch in Settings → Privacy turns them off completely.'
  },
  {
    id: 'self-host',
    question: 'Can I host the sync server myself?',
    answer:
      'The sync server source code is public under AGPL-3.0 in apps/sync-server, and a documented self-hosted setup is on the roadmap. Today, multi-device sync runs through our hosted Cloudflare Workers service.'
  }
]
