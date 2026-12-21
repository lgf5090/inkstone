import type { BuiltinTemplateCategoryDef, BuiltinTemplateDef } from './note-templates-types'
import { BUILTIN_TEMPLATE_DEFS_PART1 } from './note-templates-catalog-1'
import { BUILTIN_TEMPLATE_DEFS_PART2 } from './note-templates-catalog-2'
import { BUILTIN_TEMPLATE_DEFS_PART3 } from './note-templates-catalog-3'

export const TEMPLATE_SEED_VERSION = 3

export const BUILTIN_TEMPLATE_CATEGORIES: BuiltinTemplateCategoryDef[] = [
  { id: 'productivity', nameKey: 'template.category.productivity', position: 0, icon: '🚀', color: '#0891b2' },
  { id: 'tasks', nameKey: 'template.category.tasks', position: 1, icon: '🗂️', color: '#dc2626' },
  { id: 'learning', nameKey: 'template.category.learning', position: 2, icon: '📚', color: '#4f46e5' },
  { id: 'work', nameKey: 'template.category.work', position: 3, icon: '💼', color: '#ca8a04' },
  { id: 'life', nameKey: 'template.category.life', position: 4, icon: '☕', color: '#059669' },
  { id: 'health', nameKey: 'template.category.health', position: 5, icon: '✨', color: '#65a30d' },
  { id: 'writing', nameKey: 'template.category.writing', position: 6, icon: '📝', color: '#9333ea' },
  { id: 'industry', nameKey: 'template.category.industry', position: 7, icon: '🛠️', color: '#ea580c' },
  { id: 'templater', nameKey: 'template.category.templater', position: 8, icon: '🧩', color: '#0d9488' },
]

export const BUILTIN_TEMPLATE_DEFS: BuiltinTemplateDef[] = [
  ...BUILTIN_TEMPLATE_DEFS_PART1,
  ...BUILTIN_TEMPLATE_DEFS_PART2,
  ...BUILTIN_TEMPLATE_DEFS_PART3,
]
