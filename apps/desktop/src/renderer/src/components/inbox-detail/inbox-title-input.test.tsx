import { describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen } from '@testing-library/react'
import { InboxTitleInput } from './inbox-title-input'

describe('InboxTitleInput', () => {
  it('Enter saves the title in a window without focus, where blur() fires no blur event', () => {
    const onSave = vi.fn()
    render(
      <InboxTitleInput itemId="item-1" title="receipt-scan" placeholder="Name" onSave={onSave} />
    )
    const input = screen.getByRole('textbox', { name: 'Name' })
    // Blink (WebView2) fires no blur from blur() while its window lacks system focus (#4547).
    const blur = vi.spyOn(input, 'blur').mockImplementation(() => {})

    input.focus()
    fireEvent.change(input, { target: { value: 'Hardware store receipt' } })
    fireEvent.keyDown(input, { key: 'Enter' })

    expect(blur).toHaveBeenCalledOnce()
    expect(onSave).toHaveBeenCalledExactlyOnceWith('Hardware store receipt')
  })

  it('Enter in a focused window saves once, not again from the blur it causes', () => {
    const onSave = vi.fn()
    render(
      <InboxTitleInput itemId="item-1" title="receipt-scan" placeholder="Name" onSave={onSave} />
    )
    const input = screen.getByRole('textbox', { name: 'Name' })

    input.focus()
    fireEvent.change(input, { target: { value: 'Hardware store receipt' } })
    fireEvent.keyDown(input, { key: 'Enter' })

    expect(document.activeElement).not.toBe(input)
    expect(onSave).toHaveBeenCalledExactlyOnceWith('Hardware store receipt')
  })
})
