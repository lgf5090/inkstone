# Music transcoder external executor contract

The Worker never bundles FFmpeg. When network transcode preference is enabled, the Worker calls a
small external HTTP executor configured through server-side environment variables:

- `MUSIC_TRANSCODE_WORKER_URL`: base URL of the executor. The Worker posts to `<base>/transcode`.
- `MUSIC_TRANSCODE_WORKER_SECRET`: optional bearer token sent as `Authorization: Bearer <secret>`.

When `MUSIC_TRANSCODE_WORKER_URL` is empty, `POST /api/music/library/tracks/:trackId/variants/transcode`
returns HTTP `503` with error code `music_transcode_unconfigured` and
`GET /api/music/library/transcode/status` returns `{ "configured": false }`. The client UI shows that
state explicitly and keeps streaming the original source.

## Request

`POST <MUSIC_TRANSCODE_WORKER_URL>/transcode`

```json
{
  "userId": "owner-id",
  "trackId": "track-id",
  "provider": "netease",
  "providerId": "12345",
  "quality": "compact",
  "preferredFormat": "opus"
}
```

## Response

Return JSON with one of these statuses:

```json
{
  "status": "ready",
  "r2Key": "music/transcode/<userId>/<trackId>-compact.opus",
  "format": "opus",
  "size": 1234567
}
```

or `{ "status": "processing" }` / `{ "status": "failed", "error": "reason" }`.

`r2Key` must be an object already uploaded to the deployment's R2 bucket and must stay under
`music/transcode/<userId>/` (the Worker rejects keys outside that prefix and rejects `..`). The
executor owns source acquisition, ffmpeg invocation and uploading the result to R2; credentials stay
on the executor side and are never sent to clients.
