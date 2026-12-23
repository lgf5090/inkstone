export interface GraphqlSchemaField {
  name: string
  description?: string
  type: string
  args: Array<{ name: string; type: string; description?: string }>
}

export interface GraphqlSchemaType {
  name: string
  kind: string
  description?: string
  fields: GraphqlSchemaField[]
}

export interface GraphqlSchema {
  queryType: string | null
  mutationType: string | null
  types: GraphqlSchemaType[]
}

/** Standard GraphQL introspection document used by the schema browser. */
export const INTROSPECTION_QUERY = `query InkstoneIntrospection {
  __schema {
    queryType { name }
    mutationType { name }
    types {
      kind
      name
      description
      fields(includeDeprecated: true) {
        name
        description
        args {
          name
          description
          type { kind name ofType { kind name ofType { kind name } } }
        }
        type { kind name ofType { kind name ofType { kind name } } }
      }
    }
  }
}`

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}
}

function text(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

function unwrapType(value: unknown): string {
  const type = asRecord(value)
  const name = text(type.name)
  if (name) return name
  const inner = unwrapType(type.ofType)
  if (!inner) return ''
  if (text(type.kind) === 'NON_NULL') return `${inner}!`
  if (text(type.kind) === 'LIST') return `[${inner}]`
  return inner
}

/** Parses a GraphQL introspection response into the compact shape the schema browser renders. */
export function parseIntrospection(body: string): GraphqlSchema | null {
  let parsed: Record<string, unknown>
  try {
    parsed = asRecord(JSON.parse(body))
  } catch {
    return null
  }
  const schema = asRecord(asRecord(parsed.data).__schema)
  if (!Array.isArray(schema.types)) return null
  const types: GraphqlSchemaType[] = []
  for (const raw of schema.types) {
    const entry = asRecord(raw)
    const name = text(entry.name)
    if (!name || name.startsWith('__')) continue
    const fields = Array.isArray(entry.fields) ? entry.fields.map((fieldRaw) => {
      const field = asRecord(fieldRaw)
      return {
        name: text(field.name),
        description: text(field.description) || undefined,
        type: unwrapType(field.type),
        args: Array.isArray(field.args) ? field.args.map((argRaw) => {
          const arg = asRecord(argRaw)
          return { name: text(arg.name), type: unwrapType(arg.type), description: text(arg.description) || undefined }
        }) : [],
      }
    }).filter((field) => field.name) : []
    types.push({ name, kind: text(entry.kind), description: text(entry.description) || undefined, fields })
  }
  types.sort((left, right) => left.name.localeCompare(right.name))
  return {
    queryType: text(asRecord(schema.queryType).name) || null,
    mutationType: text(asRecord(schema.mutationType).name) || null,
    types,
  }
}

/** Root Query/Mutation fields available to complete at the top level of an operation. */
export function rootFields(schema: GraphqlSchema): GraphqlSchemaField[] {
  const roots = [schema.queryType, schema.mutationType].filter((name): name is string => Boolean(name))
  return roots.flatMap((name) => schema.types.find((type) => type.name === name)?.fields ?? [])
}

/** Fields whose names match the token the reader is typing; empty prefix lists every field. */
export function completionFields(schema: GraphqlSchema, typeName: string | null, prefix: string): GraphqlSchemaField[] {
  const wanted = prefix.trim().toLowerCase()
  const fields = typeName
    ? (schema.types.find((type) => type.name === typeName)?.fields ?? [])
    : rootFields(schema)
  return wanted ? fields.filter((field) => field.name.toLowerCase().startsWith(wanted)) : fields
}