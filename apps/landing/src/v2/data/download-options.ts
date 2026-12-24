import {
  downloadStartedHref,
  platformForOS,
  type DetectedOS,
  type DownloadPlatform
} from '../../lib/download.ts'

export type DownloadBrandKind = 'mac' | 'windows' | 'linux' | 'ios' | 'android'

export type DownloadMenuItem = {
  readonly id: string
  readonly label: string
  readonly sublabel?: string
  readonly kind: DownloadBrandKind
  readonly to?: string
  readonly platform?: DownloadPlatform
  readonly badge?: 'Beta' | 'Soon'
}

export const V2_DESKTOP_DOWNLOADS: readonly DownloadMenuItem[] = [
  {
    id: 'mac-arm64',
    label: 'macOS',
    sublabel: 'Apple Silicon',
    kind: 'mac',
    to: downloadStartedHref('mac-arm64'),
    platform: 'mac-arm64'
  },
  {
    id: 'mac-x64',
    label: 'macOS',
    sublabel: 'Intel',
    kind: 'mac',
    to: downloadStartedHref('mac-x64'),
    platform: 'mac-x64'
  },
  {
    id: 'windows',
    label: 'Windows',
    sublabel: '64-bit',
    kind: 'windows',
    to: downloadStartedHref('windows'),
    platform: 'windows'
  },
  {
    id: 'linux-appimage',
    label: 'Linux',
    sublabel: 'AppImage',
    kind: 'linux',
    to: downloadStartedHref('linux'),
    platform: 'linux'
  },
  {
    id: 'linux-deb',
    label: 'Linux',
    sublabel: '.deb',
    kind: 'linux',
    to: downloadStartedHref('linux-deb'),
    platform: 'linux-deb'
  }
] as const

export const V2_MOBILE_DOWNLOADS: readonly DownloadMenuItem[] = [
  {
    id: 'ios',
    label: 'iOS',
    sublabel: 'iPhone & iPad',
    kind: 'ios',
    to: '/ios-beta',
    badge: 'Beta'
  },
  {
    id: 'android',
    label: 'Android',
    sublabel: 'Google Play & APK',
    kind: 'android',
    badge: 'Soon'
  }
] as const

export function primaryDownloadForOS(os: DetectedOS): {
  readonly label: string
  readonly to: string
  readonly logo: 'mac' | 'windows' | 'linux' | 'ios' | 'fallback'
} {
  if (os === 'mac') {
    return { label: 'Download for Mac', to: downloadStartedHref('mac-arm64'), logo: 'mac' }
  }
  if (os === 'windows') {
    return { label: 'Download for Windows', to: downloadStartedHref('windows'), logo: 'windows' }
  }
  if (os === 'linux') {
    return { label: 'Download for Linux', to: downloadStartedHref('linux'), logo: 'linux' }
  }
  if (os === 'ios') {
    return { label: 'Download for iOS', to: '/ios-beta', logo: 'ios' }
  }
  const platform = platformForOS(os)
  return {
    label: 'Download free',
    to: platform ? downloadStartedHref(platform) : '/download',
    logo: 'fallback'
  }
}
