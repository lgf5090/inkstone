export const BLOG_D1_BATCH_SIZE = 99
export const BLOG_REVISION_RETENTION = 20

export function blogBatches<T>(values: readonly T[], size = BLOG_D1_BATCH_SIZE): T[][] {
  const batches: T[][] = []
  for (let index = 0; index < values.length; index += size) {
    batches.push(values.slice(index, index + size))
  }
  return batches
}
