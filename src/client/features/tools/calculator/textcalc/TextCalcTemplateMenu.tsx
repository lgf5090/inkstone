import type { RefObject } from 'react'
import { Menu } from '../../../../components/overlay'
import { calcT } from '../lib/calc-i18n'
import { TEXTCALC_TEMPLATES } from './templates'

export function TextCalcTemplateMenu({
  anchor,
  open,
  onClose,
  onSelect,
}: {
  anchor: RefObject<HTMLDivElement | null>
  open: boolean
  onClose: () => void
  onSelect: (body: string) => void
}) {
  return (
    <Menu
      anchor={anchor}
      open={open}
      onClose={onClose}
      align="end"
      width={220}
      label={calcT('tools.calculator.textcalc.examples')}
      items={TEXTCALC_TEMPLATES.map((template) => ({
        id: template.id,
        label: calcT(template.labelKey),
        onSelect: () => onSelect(template.body),
      }))}
    />
  )
}