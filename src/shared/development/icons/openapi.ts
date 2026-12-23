export function buildIconsOpenApi(origin: string): Record<string, unknown> {
  const base = `${origin}/api/development/icons`
  const json = (schema: Record<string, unknown>) => ({ 'application/json': { schema } })
  return {
    openapi: '3.1.0',
    info: { title: 'Inkstone Icons API', version: '1.0.0', description: 'Icon library, conversion, export and share API. Authenticate with a session cookie or an icn_ personal access token.' },
    servers: [{ url: base }],
    components: {
      securitySchemes: { bearerToken: { type: 'http', scheme: 'bearer', bearerFormat: 'icn_*' } },
    },
    security: [{ bearerToken: [] }],
    paths: {
      '/assets': {
        get: {
          operationId: 'searchIcons',
          summary: 'List or search icons',
          parameters: [
            { name: 'q', in: 'query', schema: { type: 'string' } },
            { name: 'limit', in: 'query', schema: { type: 'integer', maximum: 200 } },
            { name: 'state', in: 'query', schema: { type: 'string' } },
            { name: 'sort', in: 'query', schema: { type: 'string' } },
            { name: 'direction', in: 'query', schema: { type: 'string', enum: ['asc', 'desc'] } },
          ],
          responses: { '200': { description: 'Icon page', content: json({ type: 'object' }) } },
        },
        post: {
          operationId: 'uploadIcon',
          summary: 'Upload an icon file',
          requestBody: { required: true, content: { 'multipart/form-data': { schema: { type: 'object', properties: { file: { type: 'string', format: 'binary' }, collectionId: { type: 'string' }, optimize: { type: 'string' } } } } } },
          responses: { '201': { description: 'Uploaded icon', content: json({ type: 'object' }) } },
        },
      },
      '/assets/{id}': {
        get: { operationId: 'getIcon', summary: 'Get icon details', parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }], responses: { '200': { description: 'Icon detail', content: json({ type: 'object' }) } } },
        patch: { operationId: 'updateIcon', summary: 'Update icon metadata or collection', parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }], responses: { '200': { description: 'Updated icon', content: json({ type: 'object' }) } } },
        delete: { operationId: 'deleteIcon', summary: 'Move an icon to the recycle bin', parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }], responses: { '200': { description: 'Deleted', content: json({ type: 'object' }) } } },
      },
      '/collections': {
        get: { operationId: 'listCollections', summary: 'List collections', responses: { '200': { description: 'Collections', content: json({ type: 'array', items: { type: 'object' } }) } } },
      },
      '/exports': {
        post: {
          operationId: 'exportIcons',
          summary: 'Create an icon export bundle',
          requestBody: { required: true, content: json({ type: 'object', required: ['format', 'assetIds'], properties: { format: { type: 'string' }, assetIds: { type: 'array', items: { type: 'string' } }, options: { type: 'object' }, framework: { type: 'string' } } }) },
          responses: { '201': { description: 'Export artifact', content: json({ type: 'object' }) } },
        },
      },
      '/tokens': {
        get: { operationId: 'listTokens', summary: 'List personal access tokens', responses: { '200': { description: 'Tokens', content: json({ type: 'array', items: { type: 'object' } }) } } },
        post: { operationId: 'createToken', summary: 'Create a personal access token', requestBody: { required: true, content: json({ type: 'object', required: ['name'], properties: { name: { type: 'string' } } }) }, responses: { '201': { description: 'Token', content: json({ type: 'object' }) } } },
      },
      '/shares': {
        get: { operationId: 'listShares', summary: 'List public share links', responses: { '200': { description: 'Shares', content: json({ type: 'array', items: { type: 'object' } }) } } },
      },
      '/share/{token}': {
        get: { operationId: 'viewShare', security: [], summary: 'View a public read-only collection share', parameters: [{ name: 'token', in: 'path', required: true, schema: { type: 'string' } }], responses: { '200': { description: 'HTML share page', content: { 'text/html': { schema: { type: 'string' } } } } } },
      },
    },
  }
}