// @vitest-environment jsdom
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { feedIdFor } from '@shared/rss/model'
import { parseFeed } from '../src/client/lib/rss/feed'
import { parseServerFeed } from '../src/worker/lib/rss-parse'

interface Fixture {
  file: string
  url: string
  title: string
  siteUrl: string
  imageUrl: string
  publishedTs: number
  entry: { title: string, link: string, summary: string, content: string, imageUrl: string, audioUrl: string }
}

const FIXTURES: Fixture[] = [
  {
    file: 'rss2.xml',
    url: 'https://golden.example/feed.xml',
    title: 'Golden RSS',
    siteUrl: 'https://golden.example/',
    imageUrl: 'https://golden.example/logo.png',
    publishedTs: Date.UTC(2025, 8, 2, 8, 30),
    entry: { title: 'First & Best', link: 'https://golden.example/first', summary: 'Body one', content: '<p>Body <em>one</em></p>', imageUrl: 'https://golden.example/cover.png', audioUrl: 'https://cdn.golden.example/audio.mp3' },
  },
  {
    file: 'atom.xml',
    url: 'https://golden.example/atom.xml',
    title: 'Golden Atom',
    siteUrl: 'https://golden.example/blog/',
    imageUrl: 'https://golden.example/icon.png',
    publishedTs: Date.UTC(2025, 8, 2, 10, 0),
    entry: { title: 'Atom One', link: 'https://golden.example/posts/atom-one', summary: 'Atom body', content: '<p>Atom body</p>', imageUrl: '', audioUrl: '' },
  },
  {
    file: 'jsonfeed.json',
    url: 'https://golden.example/feed.json',
    title: 'Golden JSON',
    siteUrl: 'https://golden.example/',
    imageUrl: 'https://golden.example/icon.png',
    publishedTs: Date.UTC(2025, 8, 2, 10, 0),
    entry: { title: 'JSON One', link: 'https://golden.example/json-one', summary: 'JSON body', content: '<p>JSON body</p>', imageUrl: 'https://golden.example/json-one.png', audioUrl: 'https://cdn.golden.example/json-one.mp3' },
  },
]

function common(parsed: ReturnType<typeof parseFeed>) {
  return {
    title: parsed.title,
    siteUrl: parsed.siteUrl,
    imageUrl: parsed.imageUrl,
    entries: parsed.entries.map(entry => ({
      id: entry.id,
      feedId: entry.feedId,
      title: entry.title,
      link: entry.link,
      publishedTs: entry.publishedTs,
      summary: entry.summary,
      content: entry.content,
      imageUrl: entry.imageUrl,
      audioUrl: entry.audioUrl,
    })),
  }
}

describe('shared RSS parse golden fixtures', () => {
  for (const fixture of FIXTURES) {
    it(`server and browser parsers agree on ${fixture.file}`, () => {
      const document = fs.readFileSync(path.join('tests', 'fixtures', 'rss', fixture.file), 'utf8')
      const client = parseFeed(document, fixture.url)
      const server = parseServerFeed(document, feedIdFor(fixture.url), fixture.url)
      expect(common(client)).toEqual(common(server as ReturnType<typeof parseFeed>))
      expect(common(client)).toMatchObject({
        title: fixture.title,
        siteUrl: fixture.siteUrl,
        imageUrl: fixture.imageUrl,
        entries: [expect.objectContaining(fixture.entry)],
      })
      expect(client.entries[0].publishedTs).toBe(fixture.publishedTs)
      expect(server.entries[0].publishedTs).toBe(fixture.publishedTs)
    })
  }
})