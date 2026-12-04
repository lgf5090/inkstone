import type { AddressFieldGroup, AddressFieldKey } from '@shared/tools/address/types'
import { ADDRESS_FIELD_GROUP_LABELS, ADDRESS_FIELD_KEYS, DEFAULT_ADDRESS_FIELD_KEYS, fieldKeysForGroup } from '@shared/tools/address/fields'
import { ADDRESS_FIELD_GROUPS } from '@shared/tools/address/constants'
import { Button } from '../../../../components/primitives'
import { Checkbox } from '../../../../components/form'
import { t } from '../../../../lib/i18n'

export function FieldGroupPicker({
  value,
  onChange,
}: {
  value: readonly AddressFieldKey[]
  onChange: (keys: AddressFieldKey[]) => void
}) {
  const selected = new Set(value)

  const toggleGroup = (group: AddressFieldGroup, checked: boolean) => {
    const groupKeys = fieldKeysForGroup(group)
    const next = new Set(selected)
    for (const key of groupKeys) {
      if (checked) next.add(key)
      else next.delete(key)
    }
    onChange([...next])
  }

  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between gap-2">
        <span className="text-[length:var(--text-12)] font-medium text-[var(--text-secondary)]">
          {t('tools.address.generator.field_groups')}
        </span>
        <div className="flex items-center gap-1">
          <Button size="sm" variant="ghost" onClick={() => onChange([...ADDRESS_FIELD_KEYS])}>
            {t('tools.address.generator.select_all')}
          </Button>
          <Button size="sm" variant="ghost" onClick={() => onChange([...DEFAULT_ADDRESS_FIELD_KEYS])}>
            {t('tools.address.generator.reset_default')}
          </Button>
        </div>
      </div>
      <div className="grid grid-cols-2 gap-x-4 gap-y-1 sm:grid-cols-3">
        {ADDRESS_FIELD_GROUPS.map((group) => {
          const groupKeys = fieldKeysForGroup(group)
          const selectedCount = groupKeys.filter((key) => selected.has(key)).length
          return (
            <Checkbox
              key={group}
              checked={selectedCount === groupKeys.length}
              indeterminate={selectedCount > 0 && selectedCount < groupKeys.length}
              label={`${t(ADDRESS_FIELD_GROUP_LABELS[group])} (${selectedCount}/${groupKeys.length})`}
              onChange={(checked) => toggleGroup(group, checked)}
            />
          )
        })}
      </div>
    </div>
  )
}
