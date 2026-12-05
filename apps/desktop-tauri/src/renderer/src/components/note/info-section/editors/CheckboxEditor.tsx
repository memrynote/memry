import { Checkbox } from '@/components/ui/checkbox'

interface CheckboxEditorProps {
  value: boolean
  onChange: (value: boolean) => void
  ariaLabel: string
}

export function CheckboxEditor({ value, onChange, ariaLabel }: CheckboxEditorProps) {
  return (
    <Checkbox
      checked={value}
      aria-label={ariaLabel}
      onCheckedChange={(checked) => onChange(checked === true)}
    />
  )
}
