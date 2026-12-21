/**
 * The public face of the self-hosted gateway.
 *
 * Two OpenAI formats share one canonical messages array, one reservation, one upstream call, and one
 * usage/neuron calculation. The router itself is unauthenticated; a `gw_` bearer key is the only
 * credential, and every response error is rewritten to OpenAI's `{error:{message,type,code}}` shape so
 * an Inkstone internal error can never leak to an external caller.
 */
import { Hono } from 'hono'
import type { AppBindings } from '../env'
import { listGatewayModels } from '../cloudflare/ai-gateway-models'
import { deleteGatewayResponse, readGatewayResponse } from '../cloudflare/ai-gateway-responses'
import { listImageModels } from '../cloudflare/ai-gateway-images'
import { listAudioModels } from '../cloudflare/ai-gateway-audio'
import { OpenAiError, authenticate, corsHeaders, openAiError, openAiJson, originAllowed } from './gateway-protocol-support'
import { handle, handleEmbeddings, handleImageEdits, handleImages, handleSpeech, handleTranscription, requestIdOf } from './gateway-support'
export const gatewayRoutes = new Hono<AppBindings>()

gatewayRoutes.options('*', (c) => {
  const requestId = requestIdOf()
  if (!originAllowed(c)) {
    return openAiError(new OpenAiError(403, 'Origin not allowed', 'permission_error', 'origin_not_allowed'), corsHeaders(c), requestId)
  }
  return new Response(null, { status: 204, headers: { ...corsHeaders(c), 'x-request-id': requestId } })
})

gatewayRoutes.get('/v1/models', async (c) => {
  const requestId = requestIdOf()
  try {
    await authenticate(c)
    return openAiJson({ object: 'list', data: [...listGatewayModels(), ...listImageModels(), ...listAudioModels()] }, 200, corsHeaders(c), requestId)
  } catch (error) {
    return openAiError(error, corsHeaders(c), requestId)
  }
})

gatewayRoutes.get('/v1/models/:id', async (c) => {
  const requestId = requestIdOf()
  try {
    await authenticate(c)
    const id = c.req.param('id')
    const model = [...listGatewayModels(), ...listImageModels(), ...listAudioModels()].find((entry) => entry.id === id)
    if (!model) throw new OpenAiError(404, `The model "${id}" does not exist`, 'invalid_request_error', 'model_not_found', 'model')
    return openAiJson(model, 200, corsHeaders(c), requestId)
  } catch (error) {
    return openAiError(error, corsHeaders(c), requestId)
  }
})

gatewayRoutes.post('/v1/chat/completions', (c) => handle(c, 'chat'))

gatewayRoutes.post('/v1/embeddings', (c) => handleEmbeddings(c))

gatewayRoutes.post('/v1/images/generations', (c) => handleImages(c))

gatewayRoutes.post('/v1/images/edits', (c) => handleImageEdits(c))

gatewayRoutes.post('/v1/audio/transcriptions', (c) => handleTranscription(c, 'transcribe'))

gatewayRoutes.post('/v1/audio/translations', (c) => handleTranscription(c, 'translate'))

gatewayRoutes.post('/v1/audio/speech', (c) => handleSpeech(c))

gatewayRoutes.post('/v1/responses', (c) => handle(c, 'responses'))

gatewayRoutes.get('/v1/responses/:id', async (c) => {
  const requestId = requestIdOf()
  try {
    const key = await authenticate(c)
    const stored = await readGatewayResponse(c.env, key.userId, c.req.param('id'))
    if (!stored) {
      throw new OpenAiError(404, 'The response does not exist or has expired', 'invalid_request_error', 'response_not_found', 'response_id')
    }
    return openAiJson({
      id: stored.id,
      object: 'response',
      created_at: stored.createdAt,
      completed_at: stored.createdAt,
      status: 'completed',
      error: null,
      incomplete_details: null,
      model: stored.model,
      instructions: stored.instructions,
      metadata: stored.metadata ?? {},
      parallel_tool_calls: true,
      previous_response_id: stored.previousResponseId,
      store: true,
      truncation: 'disabled',
      temperature: 1,
      top_p: 1,
      tools: [],
      tool_choice: 'auto',
      output: stored.outputItems,
      usage: stored.usage,
    }, 200, corsHeaders(c), requestId)
  } catch (error) {
    return openAiError(error, corsHeaders(c), requestId)
  }
})

gatewayRoutes.delete('/v1/responses/:id', async (c) => {
  const requestId = requestIdOf()
  try {
    const key = await authenticate(c)
    const id = c.req.param('id')
    const deleted = await deleteGatewayResponse(c.env, key.userId, id)
    if (!deleted) {
      throw new OpenAiError(404, 'The response does not exist or has expired', 'invalid_request_error', 'response_not_found', 'response_id')
    }
    return openAiJson({ id, object: 'response.deleted', deleted: true }, 200, corsHeaders(c), requestId)
  } catch (error) {
    return openAiError(error, corsHeaders(c), requestId)
  }
})

gatewayRoutes.all('/v1/*', (c) => {
  const requestId = requestIdOf()
  return openAiError(
    new OpenAiError(404, `Unknown gateway endpoint: ${c.req.method} ${c.req.path}`, 'invalid_request_error', 'not_found'),
    corsHeaders(c),
    requestId,
  )
})


