/** Notes templates, templater options and note webhook constants. */
/**
 * The template inserted at the top of a new note. Keep the placeholders ASCII:
 * they are filled in at creation time with the note title and the current
 * date and time. The first line must be `---`, since a leading blank line would
 * stop the front matter from parsing at all.
 */
export const DEFAULT_NEW_NOTE_TEMPLATE = `---
title: {{title}}
createdAt: {{createdAt}}
tags: []
aliases:
  - ''
---

`

/**
 * Ceiling the server applies to the stored template. The settings editor caps
 * input at the same number so what a reader sees in the preview is what the
 * account keeps.
 */
export const NEW_NOTE_TEMPLATE_MAX_LENGTH = 4096

/**
 * Trash retention: a note in the trash is permanently purged once it has been deleted this many
 * days. Zero is a valid choice meaning "never auto-delete". The default matches the shipped copy
 * and the server sweep's fallback when an account has no stored preference.
 */
export const NOTES_TRASH_RETENTION_DAYS_DEFAULT = 30
export const NOTES_TRASH_RETENTION_DAYS_MIN = 7
export const NOTES_TRASH_RETENTION_DAYS_MAX = 365

/** Device-local snapshot cadence and retention, following Obsidian file recovery defaults. */
export const NOTE_LOCAL_SNAPSHOT_INTERVAL_MINUTES_DEFAULT = 5
export const NOTE_LOCAL_SNAPSHOT_INTERVAL_MINUTES_MIN = 1
export const NOTE_LOCAL_SNAPSHOT_INTERVAL_MINUTES_MAX = 120
export const NOTE_LOCAL_SNAPSHOT_RETENTION_DAYS_DEFAULT = 7
export const NOTE_LOCAL_SNAPSHOT_RETENTION_DAYS_MIN = 1
export const NOTE_LOCAL_SNAPSHOT_RETENTION_DAYS_MAX = 90

/** The choices the templater section offers, spelled once so the merge and the panel cannot drift. */
export const TEMPLATER_FILE_CREATION_MODES = ['none', 'folder', 'regex'] as const

export const TEMPLATER_INTELLISENSE_RENDER = ['0', '1', '2', '3', '4'] as const

export const TEMPLATER_SCRIPT_POLICIES = ['readonly', 'trusted'] as const

export const NOTE_SAVED_SEARCH_MAX = 20

export const NOTE_SAVED_SEARCH_NAME_MAX = 60

export const NOTE_SAVED_SEARCH_QUERY_MAX = 200

export const OFFLINE_NOTES_MAX = 200

export const NOTE_WEBHOOK_EVENTS = ['note.created', 'note.updated', 'note.deleted', 'rss.article.new'] as const
