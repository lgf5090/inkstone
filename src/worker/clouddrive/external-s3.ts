import { AwsClient } from 'aws4fetch'
import type { Env } from '../env'
import { ApiError } from '../lib/errors'
import { checkTarget } from '../lib/outbound'
import type { CloudDriveMountInfo } from './lib'
import { s3RequestUrl } from './storage-urls'
import { configOf, credentialsOf, storageFor } from './external-config'
import { discard, externalAwsFetch } from './external-support'

export function bucketName(config: Record<string, unknown>): string {
  return String(config.bucketName ?? '')
}

export async function s3AbsoluteClient(
  env: Env,
  db: D1Database,
  mount: CloudDriveMountInfo,
): Promise<{ aws: AwsClient; config: Record<string, unknown>; endpoint: URL }> {
  const storage = await storageFor(db, mount.id, mount.storageId)
  if (!storage || storage.type !== 's3') throw new ApiError(502, 'clouddrive_mount_unavailable', 'The mount configuration is missing')
  const config = configOf(storage)
  const target = checkTarget(String(config.endpoint ?? ''))
  if (!target.url) throw new ApiError(502, 'clouddrive_mount_unavailable', target.error)
  const credentials = await credentialsOf(env, storage)
  return {
    config,
    endpoint: target.url,
    aws: new AwsClient({
      accessKeyId: credentials.accessKeyId ?? '', secretAccessKey: credentials.secretAccessKey ?? '',
      region: String(config.region ?? 'auto'), service: 's3', retries: 1,
    }),
  }
}

export async function putS3Key(
  env: Env,
  db: D1Database,
  mount: CloudDriveMountInfo,
  key: string,
  bytes: Uint8Array,
  contentType: string,
): Promise<void> {
  const { aws, config, endpoint } = await s3AbsoluteClient(env, db, mount)
  const response = await externalAwsFetch(aws, s3RequestUrl(endpoint, config, key).toString(), {
    method: 'PUT', headers: { 'Content-Type': contentType }, body: bytes.slice().buffer,
  })
  await discard(response)
  if (!response.ok) throw new ApiError(502, 'clouddrive_mount_unavailable', `S3 write failed (${response.status})`)
}

