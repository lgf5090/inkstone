import type { SchemaMigration } from './schema-types'
import { SCHEMA_MIGRATIONS_6_A } from './schema-migrations-6a'
import { SCHEMA_MIGRATIONS_6_B } from './schema-migrations-6b'

export const SCHEMA_MIGRATIONS_6: readonly SchemaMigration[] = [...SCHEMA_MIGRATIONS_6_A, ...SCHEMA_MIGRATIONS_6_B]
