// Derived from Xget (AGPL-3.0-only) src/protocols/git.js, via mpages functions/_lib/development/xget, with Inkstone adaptations.

const GIT_LFS_OBJECT_PATH = /\/objects\/[a-fA-F0-9]{64}$/

export function isGitRequest(request: Request, url: URL): boolean {
  void request
  return (
    url.pathname.endsWith('/info/refs') ||
    url.pathname.endsWith('/git-upload-pack') ||
    url.pathname.endsWith('/git-receive-pack')
  )
}

export function isGitLFSRequest(request: Request, url: URL): boolean {
  void request
  return (
    url.pathname.includes('/info/lfs') ||
    url.pathname.includes('/objects/batch') ||
    GIT_LFS_OBJECT_PATH.test(url.pathname)
  )
}

export function configureGitHeaders(
  headers: Headers,
  request: Request,
  url: URL,
  isLFS: boolean,
): void {
  if (!isLFS) {
    if (!headers.has('User-Agent')) headers.set('User-Agent', 'git/2.34.1')
    if (request.method === 'POST' && url.pathname.endsWith('/git-upload-pack')) {
      if (!headers.has('Content-Type')) {
        headers.set('Content-Type', 'application/x-git-upload-pack-request')
      }
    }
    if (request.method === 'POST' && url.pathname.endsWith('/git-receive-pack')) {
      if (!headers.has('Content-Type')) {
        headers.set('Content-Type', 'application/x-git-receive-pack-request')
      }
    }
    return
  }

  if (!headers.has('User-Agent')) {
    headers.set('User-Agent', 'git-lfs/3.0.0 (GitHub; darwin amd64; go 1.17.2)')
  }
  if (url.pathname.includes('/objects/batch')) {
    if (!headers.has('Accept')) headers.set('Accept', 'application/vnd.git-lfs+json')
    if (request.method === 'POST' && !headers.has('Content-Type')) {
      headers.set('Content-Type', 'application/vnd.git-lfs+json')
    }
  }
  if (GIT_LFS_OBJECT_PATH.test(url.pathname)) {
    if (!headers.has('Accept')) headers.set('Accept', 'application/octet-stream')
  }
}
