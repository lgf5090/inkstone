import { t } from '../../lib/i18n'
import { Button } from '../../components/primitives'
import { Input, Select } from '../../components/form'
import { categoryDisplayName } from './api'
import { useNavApp } from './NavAppContext'

export function NavBulkBar() {
  const {
    selectedLinks, setSelectedLinks, bulkTags, setBulkTags, bulkTag, bulkCategory,
    setBulkCategory, categories, bulkMove, bulkDelete,
  } = useNavApp()
  if (selectedLinks.size === 0) return null
  return (
    <section aria-label={t('nav.bulk.title')} className="mx-2 mb-2 flex shrink-0 flex-wrap items-center gap-2 rounded-[var(--r-md)] border border-[var(--border-default)] bg-[var(--bg-surface)] p-2 sm:mx-3">
      <span role="status" aria-live="polite" className="text-[length:var(--text-12)] font-medium text-[var(--text-primary)]">{t('nav.checker.selected', { count: selectedLinks.size })}</span>
      <Input value={bulkTags} onChange={(event) => setBulkTags(event.target.value)} placeholder={t('nav.bulk.tags_placeholder')} aria-label={t('nav.bulk.tags')} className="w-40" />
      <Button size="sm" variant="secondary" onClick={() => void bulkTag()}>{t('nav.bulk.tag')}</Button>
      <Select value={bulkCategory} onChange={(event) => setBulkCategory(event.target.value)} aria-label={t('nav.bulk.move')} className="w-40">
        <option value="">{t('nav.bulk.move')}</option>
        {categories.map((category) => <option key={category.id} value={category.id}>{categoryDisplayName(category.name, category.kind)}</option>)}
      </Select>
      <Button size="sm" variant="secondary" disabled={!bulkCategory} onClick={() => void bulkMove()}>{t('nav.bulk.move')}</Button>
      <Button size="sm" variant="danger" onClick={() => void bulkDelete()}>{t('nav.delete')}</Button>
      <Button size="sm" variant="ghost" onClick={() => setSelectedLinks(new Set())}>{t('nav.bulk.clear')}</Button>
    </section>
  )
}