const REMOTE_SOURCE = /^https?:\/\//i

/**
 * Turns every picture hosted somewhere else into a link the reader has to choose.
 *
 * A note keeps its attachments on this server, so an `http(s)` source is a third-party address that
 * was pasted in with the text. Fetching it while the note is drawn tells that server when the note
 * was opened, from where, and how often — which is the whole point of a tracking pixel. The link
 * keeps the address visible and one click away instead.
 */
export function holdRemoteImages(html: string, label: string): string {
  const document = new DOMParser().parseFromString(html, 'text/html')
  for (const image of [...document.querySelectorAll('img')]) {
    const source = image.getAttribute('src') ?? ''
    if (!REMOTE_SOURCE.test(source)) continue
    const link = document.createElement('a')
    link.href = source
    link.target = '_blank'
    link.rel = 'noopener noreferrer'
    link.setAttribute('data-remote-image', '')
    link.textContent = label
    image.replaceWith(link)
  }
  return document.body.innerHTML
}
