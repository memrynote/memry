import { createElement, type ReactNode } from 'react'
import { renderHook } from '@testing-library/react'
import { MotionConfig } from 'motion/react'
import { describe, expect, it } from 'vitest'
import { useStreamingText } from './use-streaming-text'

describe('useStreamingText', () => {
  it('shows new text at once when the app reduces motion and the OS does not', () => {
    // #given the app's Reduce motion setting, which reaches components as this MotionConfig,
    // while the OS prefers-reduced-motion query stays false
    expect(window.matchMedia('(prefers-reduced-motion)').matches).toBe(false)
    const wrapper = ({ children }: { children: ReactNode }) =>
      createElement(MotionConfig, { reducedMotion: 'always' }, children)
    const { result, rerender } = renderHook(({ text }) => useStreamingText(text), {
      wrapper,
      initialProps: { text: 'Hello' }
    })

    // #when the reply grows
    const grown = 'Hello, this reply arrived after mount'
    rerender({ text: grown })

    // #then it is shown in full without typing
    expect(result.current).toEqual({ shown: grown, typing: false })
  })
})
