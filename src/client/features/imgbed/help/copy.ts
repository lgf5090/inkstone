import type { AppLocale } from '@shared/types'
import { t } from '../../../lib/i18n'

export function helpCopy(locale: AppLocale) {
  void locale
  return {
    title: t('imgbed.help.ui.title'),
    home: t('imgbed.help.ui.home'),
    help: t('imgbed.help.ui.help'),
    intro: t('imgbed.help.ui.intro'),
    search: t('imgbed.help.ui.search'),
    searchPlaceholder: t('imgbed.help.ui.search_placeholder'),
    submit: t('imgbed.help.ui.submit'),
    clear: t('imgbed.help.ui.clear'),
    results: t('imgbed.help.ui.results'),
    empty: t('imgbed.help.ui.empty'),
    all: t('imgbed.help.ui.all'),
    notFound: t('imgbed.help.ui.not_found'),
    notFoundHint: t('imgbed.help.ui.not_found_hint'),
    related: t('imgbed.help.ui.related'),
    settings: t('imgbed.help.ui.settings'),
    publicGallery: t('imgbed.help.ui.public_gallery'),
  }
}
