import { useState } from 'react'
import { mountStage, type Stage, type StageScene } from './stage'

/**
 * The element a scene draws into. It mounts with the first props it is given, so change its
 * `key` to rebuild. A browser without WebGL2 reports `onFail` and keeps the still picture.
 */
export function StageCanvas({
  build,
  onFail
}: {
  build: (stage: Stage) => StageScene
  onFail: () => void
}) {
  const [mount] = useState(() => (element: HTMLDivElement) => {
    try {
      return mountStage(element, build)
    } catch (error) {
      console.warn('[hero] WebGL scene unavailable', error)
      onFail()
      return undefined
    }
  })

  return <div ref={mount} aria-hidden="true" className="absolute inset-0" />
}
