import { MarkdownBody } from "@/features/preview/MarkdownBody"
import { prepareShareMarkup } from "@/features/share/share-markdown"

export function EmailMarkdownBody({ source }: { source: string }) {
  return (
    <MarkdownBody
      source={source}
      className="email-markdown-prose"
      transformHtml={prepareShareMarkup}
    />
  )
}
