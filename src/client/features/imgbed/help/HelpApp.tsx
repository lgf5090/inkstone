import { type ReactElement } from 'react'
import { ArrowLeft, CircleHelp, Images, Search } from 'lucide-react'
import { Input } from '../../../components/form'
import { Button, buttonClass } from '../../../components/primitives'
import { useLocale } from '../../../lib/i18n'
import { useSearch, usePathname } from '../../../lib/app-history'
import { MarkdownBody } from "@/features/preview/MarkdownBody"
import { helpCopy } from './copy'
import { HELP_ROOT, helpSlugFromPath } from './routes'
import { getHelpTopic, searchHelpTopics, topicPath, type HelpTopic } from './topics'

const LINK_CLASS = 'rounded-[var(--r-sm)] text-[var(--accent)] underline underline-offset-2 hover:text-[var(--accent-hover)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)]'

export function HelpApp(): ReactElement {
  const pathname = usePathname()
  const search = useSearch()
  const locale = useLocale()
  const copy = helpCopy(locale)
  const slug = helpSlugFromPath(pathname)
  const topic = getHelpTopic(slug ?? null)
  const query = new URLSearchParams(search).get('q')?.trim() ?? ''
  const results = query ? searchHelpTopics(query) : []

  return (
    <div className="min-h-full bg-[var(--bg-base)] px-4 py-6 text-[length:var(--text-13)] md:px-6 md:py-8">
      <div className="mx-auto max-w-3xl min-w-0">
        <header className="flex flex-wrap items-center gap-2 border-b border-[var(--border-subtle)] pb-4">
          <span className="flex size-8 shrink-0 items-center justify-center rounded-[var(--r-md)] bg-[var(--accent-soft)] text-[var(--accent-on-soft)]">
            <Images size={17} aria-hidden="true" />
          </span>
          <div className="min-w-0 flex-1">
            <a href={HELP_ROOT} className={`${LINK_CLASS} inline-flex items-center gap-1.5 font-semibold no-underline`}>
              <CircleHelp size={15} aria-hidden="true" />
              {copy.title}
            </a>
          </div>
          <a href="/imgbed/settings" className={`${LINK_CLASS} shrink-0 text-[length:var(--text-12)]`}>{copy.settings}</a>
        </header>

        <main className="min-w-0 py-6">
          <HelpSearch query={query} />

          {query ? (
            <section aria-labelledby="help-results" className="mb-8">
              <h2 id="help-results" className="mb-3 text-[length:var(--text-14)] font-semibold text-[var(--text-primary)]">
                {copy.results.replace('{count}', String(results.length))}
              </h2>
              {results.length ? (
                <ul className="space-y-2">
                  {results.map((result) => <li key={result.slug}><TopicCard topic={result} locale={locale} /></li>)}
                </ul>
              ) : <p className="text-[var(--text-tertiary)]">{copy.empty}</p>}
            </section>
          ) : null}

          {slug === null ? (
            <section aria-labelledby="help-topics">
              <h1 id="help-topics" className="text-[length:var(--text-20)] font-semibold text-[var(--text-primary)]">{copy.home}</h1>
              <p className="mt-2 mb-5 leading-relaxed text-[var(--text-secondary)]">{copy.intro}</p>
              <ol className="space-y-2">
                {searchHelpTopics('').map((item) => <li key={item.slug}><TopicCard topic={item} locale={locale} /></li>)}
              </ol>
            </section>
          ) : topic ? (
            <article key={topic.slug} aria-labelledby="help-topic-title">
              <a href={HELP_ROOT} className={`${LINK_CLASS} mb-4 inline-flex items-center gap-1 text-[length:var(--text-12)]`}>
                <ArrowLeft size={13} aria-hidden="true" />{copy.all}
              </a>
              <h1 id="help-topic-title" className="text-[length:var(--text-22)] font-semibold text-[var(--text-primary)]">{topic.title[locale]}</h1>
              <p className="mt-2 mb-6 leading-relaxed text-[var(--text-secondary)]">{topic.summary[locale]}</p>
              <MarkdownBody
                source={topic.markdown[locale]}
                math={false}
                mermaid={false}
                chart={false}
                className="help-markdown min-w-0 break-words text-[var(--text-primary)]"
              />
              <nav aria-label={copy.related} className="mt-8 border-t border-[var(--border-subtle)] pt-4">
                <h2 className="mb-2 text-[length:var(--text-14)] font-semibold text-[var(--text-primary)]">{copy.related}</h2>
                <ul className="flex flex-wrap gap-x-4 gap-y-2">
                  {topic.related.map((relatedSlug) => {
                    const related = getHelpTopic(relatedSlug)
                    return related ? <li key={related.slug}><a className={LINK_CLASS} href={topicPath(related.slug)}>{related.title[locale]}</a></li> : null
                  })}
                </ul>
              </nav>
            </article>
          ) : (
            <section aria-labelledby="help-not-found" className="py-8">
              <h1 id="help-not-found" className="text-[length:var(--text-20)] font-semibold text-[var(--text-primary)]">{copy.notFound}</h1>
              <p className="mt-2 mb-5 text-[var(--text-secondary)]">{copy.notFoundHint}</p>
              <a href={HELP_ROOT} className={buttonClass({ variant: 'secondary' })}><ArrowLeft size={14} aria-hidden="true" />{copy.home}</a>
            </section>
          )}
        </main>
      </div>
    </div>
  )
}

function HelpSearch({ query }: { query: string }): ReactElement {
  const locale = useLocale()
  const copy = helpCopy(locale)
  return (
    <form key={query} action={HELP_ROOT} method="get" role="search" className="mb-8">
      <label htmlFor="help-search" className="mb-2 block font-medium text-[var(--text-primary)]">{copy.search}</label>
      <div className="flex min-w-0 flex-col gap-2 sm:flex-row">
        <Input
          id="help-search"
          name="q"
          type="search"
          defaultValue={query}
          placeholder={copy.searchPlaceholder}
          leading={<Search size={14} aria-hidden="true" />}
          className="min-w-0 flex-1"
          maxLength={100}
        />
        <Button type="submit" variant="primary" icon={<Search size={14} aria-hidden="true" />}>{copy.submit}</Button>
      </div>
      {query ? <a href={HELP_ROOT} className={`${LINK_CLASS} mt-2 inline-block text-[length:var(--text-12)]`}>{copy.clear}</a> : null}
    </form>
  )
}

function TopicCard({ topic, locale }: { topic: HelpTopic; locale: ReturnType<typeof useLocale> }): ReactElement {
  return (
    <a
      href={topicPath(topic.slug)}
      className="block min-w-0 rounded-[var(--r-md)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4 hover:border-[var(--border-default)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)]"
    >
      <h3 className="text-[length:var(--text-14)] font-semibold text-[var(--text-primary)]">{topic.title[locale]}</h3>
      <p className="mt-1 leading-relaxed text-[var(--text-secondary)]">{topic.summary[locale]}</p>
    </a>
  )
}
