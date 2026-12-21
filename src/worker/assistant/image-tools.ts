/** Image generation tool definition for the assistant. */
import { ToolError, type ToolDefinition } from './tool-contract'
import { saveChatUpload } from './chat-files'
import { generateImage, IMAGE_SIZES } from './image-generation'
import { modelEndpoint } from './model-config'
import { tool } from './tool-kit'
export const IMAGE_TOOLS: ToolDefinition[] = [
  tool({
    name: 'image_generate',
    permission: 'write',
    // Two is the ceiling because a picture costs real money at the vendor, and a model that decides to
    // "try a few variations" is spending the reader's balance on a whim.
    maxCallsPerTurn: 2,
    description: 'Draw a picture with the reader\'s own image model, and show it in the reply. Use it when the reader asks for an image. Afterwards describe what you drew in words: the picture is already on screen, so do not paste a link, a data URI or base64.',
    fields: {
      prompt: {
        type: 'string',
        minLength: 1,
        maxLength: 2000,
        description: 'What to draw, written out in full: subject, style, composition and lighting. The image model sees only this.',
      },
      size: {
        type: 'string',
        enum: IMAGE_SIZES,
        optional: true,
        description: 'Only when a particular shape was asked for; otherwise leave it out and let the model choose.',
      },
    },
    async run(args, ctx) {
      const prompt = String(args.prompt)
      // The first enabled model whose purpose is image generation. There is no "active image model"
      // setting to consult: the reader marks a model as the image one by its purpose, and a second one
      // listed after it is a spare rather than a preference to be resolved here.
      const model = (await ctx.store.listModels()).find((entry) => entry.enabled && entry.purpose === 'image_generate')
      if (!model) {
        throw new ToolError('No image model is configured. Add one under Assistant settings → Models and set its purpose to image generation.')
      }
      const provider = await ctx.store.providerRecord(model.providerId)
      if (!provider) throw new ToolError('The image model\'s provider is missing. Check Assistant settings → Models.')
      const picked = await ctx.store.pickProviderKey(provider)
      if (!picked) throw new ToolError('The image model\'s provider has no usable API key.')
      const call = modelEndpoint(model, provider)
      let drawn
      try {
        drawn = await generateImage({
          protocol: call.protocol,
          baseUrl: call.baseUrl,
          apiKey: picked.key,
          model: model.model,
          prompt,
          ...(typeof args.size === 'string' ? { size: args.size } : {}),
        })
      } catch (error) {
        throw new ToolError(error instanceof Error ? error.message : 'The image model failed.')
      }
      await ctx.store.markProviderKeyUsed(provider.id, picked.keyId)
      const attachment = await saveChatUpload(ctx.store, ctx.env, {
        bytes: drawn.bytes,
        mime: drawn.mime,
        filename: imageFilename(prompt, drawn.mime),
      })
      ctx.generatedAttachments?.push(attachment.id)
      return {
        drawn: { filename: attachment.filename, mime: attachment.mime, bytes: attachment.size },
        note: 'The picture is attached to this reply and the reader can already see it. Describe what you drew in words; do not repeat the prompt back or paste a link.',
      }
    },
  }),
]

/** A name the reader can tell apart in the attachment chip, taken from what they asked for. */
export function imageFilename(prompt: string, mime: string): string {
  const words = prompt
    .replace(/[\\/:*?"<>|]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 40)
    .trim()
  return `${words || 'image'}.${mime === 'image/jpeg' ? 'jpg' : mime.slice('image/'.length)}`
}
