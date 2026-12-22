/** Public exports for assistant database schema and contracts. */
export { ASSISTANT_SCHEMA_STATEMENTS_1 } from './schema-statements-1'
export { ASSISTANT_SCHEMA_STATEMENTS_2 } from './schema-statements-2'
export { ASSISTANT_SCHEMA_STATEMENTS_3 } from './schema-statements-3'
import { ASSISTANT_SCHEMA_STATEMENTS_1 } from './schema-statements-1'
import { ASSISTANT_SCHEMA_STATEMENTS_2 } from './schema-statements-2'
import { ASSISTANT_SCHEMA_STATEMENTS_3 } from './schema-statements-3'

export const ASSISTANT_SCHEMA_STATEMENTS: readonly string[] = [
  ...ASSISTANT_SCHEMA_STATEMENTS_1,
  ...ASSISTANT_SCHEMA_STATEMENTS_2,
  ...ASSISTANT_SCHEMA_STATEMENTS_3,
]

export { ASSISTANT_REQUIRED_COLUMNS, ASSISTANT_REQUIRED_INDEXES, ASSISTANT_REQUIRED_TABLES } from './schema-contract'
