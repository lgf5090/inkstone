import type { MessageKey } from '../../../lib/i18n'

export interface SqlSnippet {
  id: string
  labelKey: MessageKey
  descriptionKey: MessageKey
  sql: string
}

/** Small, editable starting points; a snippet never runs on its own. */
export const SQL_SNIPPETS: SqlSnippet[] = [
  {
    id: 'select-page',
    labelKey: 'development.database.snippets.select_page',
    descriptionKey: 'development.database.snippets.select_page_hint',
    sql: 'SELECT *\nFROM table_name\nLIMIT 100;',
  },
  {
    id: 'count',
    labelKey: 'development.database.snippets.count',
    descriptionKey: 'development.database.snippets.count_hint',
    sql: 'SELECT COUNT(*) AS total\nFROM table_name;',
  },
  {
    id: 'filter',
    labelKey: 'development.database.snippets.filter',
    descriptionKey: 'development.database.snippets.filter_hint',
    sql: 'SELECT *\nFROM table_name\nWHERE column_name = :value\nORDER BY column_name\nLIMIT 100;',
  },
  {
    id: 'create-index',
    labelKey: 'development.database.snippets.create_index',
    descriptionKey: 'development.database.snippets.create_index_hint',
    sql: 'CREATE INDEX IF NOT EXISTS idx_table_column\nON table_name (column_name);',
  },
  {
    id: 'upsert',
    labelKey: 'development.database.snippets.upsert',
    descriptionKey: 'development.database.snippets.upsert_hint',
    sql: 'INSERT INTO table_name (id, column_name)\nVALUES (:id, :value)\nON CONFLICT(id) DO UPDATE SET column_name = excluded.column_name;',
  },
  {
    id: 'transaction',
    labelKey: 'development.database.snippets.transaction',
    descriptionKey: 'development.database.snippets.transaction_hint',
    sql: 'BEGIN;\nUPDATE table_name SET column_name = :value WHERE id = :id;\nCOMMIT;',
  },
  {
    id: 'explain',
    labelKey: 'development.database.snippets.explain',
    descriptionKey: 'development.database.snippets.explain_hint',
    sql: 'EXPLAIN QUERY PLAN\nSELECT *\nFROM table_name\nWHERE column_name = :value;',
  },
  {
    id: 'table-info',
    labelKey: 'development.database.snippets.table_info',
    descriptionKey: 'development.database.snippets.table_info_hint',
    sql: "SELECT * FROM pragma_table_info('table_name');",
  },
  {
    id: 'cte',
    labelKey: 'development.database.snippets.cte',
    descriptionKey: 'development.database.snippets.cte_hint',
    sql: 'WITH recent AS (\n  SELECT * FROM table_name ORDER BY id DESC LIMIT 50\n)\nSELECT * FROM recent;',
  },
]
