import { lazyPage } from './lazy-page'

export const voiceMemoGuideRoutes = [
  {
    path: '/features/record-a-voice-memo',
    Component: lazyPage(() => import('@/pages/RecordAVoiceMemo'), 'RecordAVoiceMemoPage')
  },
  {
    path: '/features/transcribe-voice-memos-on-your-device',
    Component: lazyPage(
      () => import('@/pages/TranscribeVoiceMemosOnYourDevice'),
      'TranscribeVoiceMemosOnYourDevicePage'
    )
  }
]
