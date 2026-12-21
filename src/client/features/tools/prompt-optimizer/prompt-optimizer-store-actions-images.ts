
import { isPredefinedVariable } from '@shared/tools/prompt-optimizer/variables'
import { promptOptimizerApi } from './api'
import { t } from '../../../lib/i18n'
import { errorText, toast } from './prompt-optimizer-store-support'
import type { PromptOptimizerActionContext } from './prompt-optimizer-store-actions-context'
import type { PromptOptimizerState } from './store'

export function createPromptOptimizerImageActions(ctx: PromptOptimizerActionContext): Pick<PromptOptimizerState, 'refreshImages' | 'uploadImage' | 'generateImage' | 'understandImage' | 'applyImagePromptPreview' | 'deleteImage'> {
  const { set, get, patchDraft } = ctx
  return {
    refreshImages: async () => {
      try {
        set({ images: await promptOptimizerApi.images() })
      } catch (error) {
        toast(errorText(error), 'error')
      }
    },
    uploadImage: async (dataUrl, kind = 'image', prompt = '') => {
      try {
        const asset = await promptOptimizerApi.uploadImage(dataUrl, kind, prompt)
        await get().refreshImages()
        toast(t('tools.prompt_optimizer.image.uploaded'), 'success')
        return asset
      } catch (error) {
        toast(errorText(error), 'error')
        return null
      }
    },
    generateImage: async (prompt, size) => {
      try {
        const asset = await promptOptimizerApi.generateImage(prompt, size, get().settings?.imageModelId || undefined)
        await get().refreshImages()
        toast(t('tools.prompt_optimizer.image.generated'), 'success')
        return asset
      } catch (error) {
        toast(errorText(error), 'error')
        return null
      }
    },
    understandImage: async (imageId) => {
      try {
        const workspace = get().workspace
        const draft = get().drafts[workspace]
        return await promptOptimizerApi.understandImage(
          imageId,
          workspace === 'image_image2image' || workspace === 'image_multiimage' ? 'image2image' : 'text2image',
          draft.prompt,
          get().settings?.imageRecognitionModelId || undefined,
        )
      } catch (error) {
        toast(errorText(error), 'error')
        return null
      }
    },
    /**
     * Applying a reference-image preview writes the prompt into the workspace *and* saves the
     * variables the model embedded, so the placeholders it kept are editable next time.
     */
    applyImagePromptPreview: async (prompt, variableDefaults) => {
      const workspace = get().workspace
      patchDraft(workspace, { prompt })
      try {
        for (const [name, value] of Object.entries(variableDefaults)) {
          if (isPredefinedVariable(name)) continue
          await promptOptimizerApi.saveVariable({ name, value, description: '' })
        }
        if (Object.keys(variableDefaults).length) await get().refreshVariables()
        toast(t('tools.prompt_optimizer.image.prompt_applied'), 'success')
      } catch (error) {
        toast(errorText(error), 'error')
      }
    },
    deleteImage: async (id) => {
      try {
        await promptOptimizerApi.deleteImage(id)
        await get().refreshImages()
      } catch (error) {
        toast(errorText(error), 'error')
      }
    },
  }
}
