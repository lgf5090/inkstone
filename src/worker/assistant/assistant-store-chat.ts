import { MAX_ARTIFACT_VERSIONS } from '@shared/assistant'
import type { AssistantArtifact, AssistantArtifactVersion } from '@shared/assistant'
import { MAX_ARTIFACT_CONTENT_CHARS, MAX_ARTIFACT_TITLE_CHARS } from '@shared/assistant'
import { newId } from '../lib/id'
import { ArtifactVersionConflictError } from './assistant-store-chat-rows'

import { ARTIFACT_COLUMNS, ARTIFACT_VERSION_COLUMNS, toArtifact, toArtifactVersion } from './assistant-store-model-rows'

import type { ArtifactRow, ArtifactVersionRow } from './assistant-store-model-rows'

import { AssistantStoreMessages } from './assistant-store-chat-messages'

export abstract class AssistantStoreChat extends AssistantStoreMessages {
async listArtifacts(conversationId: string): Promise<AssistantArtifact[]> {
    const list = await this.rows<ArtifactRow>(
      `SELECT ${ARTIFACT_COLUMNS} FROM chat_artifacts
        WHERE user_id = ?1 AND conversation_id = ?2
        ORDER BY updated_at DESC, id DESC`,
      this.userId, conversationId,
    )
    return list.map(toArtifact)
  }

async getArtifact(id: string): Promise<AssistantArtifact | null> {
    const row = await this.one<ArtifactRow>(
      `SELECT ${ARTIFACT_COLUMNS} FROM chat_artifacts WHERE user_id = ?1 AND id = ?2`,
      this.userId, id,
    )
    return row ? toArtifact(row) : null
  }

async countArtifacts(conversationId: string): Promise<number> {
    const row = await this.one<{ n: number }>(
      `SELECT count(*) AS n FROM chat_artifacts WHERE user_id = ?1 AND conversation_id = ?2`,
      this.userId, conversationId,
    )
    return row?.n ?? 0
  }

async createArtifact(input: {
    conversationId: string
    title: string
    content: string
    noteId?: string | null
    source?: 'user' | 'assistant'
    messageId?: string | null
  }): Promise<AssistantArtifact> {
    const id = newId()
    const at = Date.now()
    const title = input.title.slice(0, MAX_ARTIFACT_TITLE_CHARS)
    const content = input.content.slice(0, MAX_ARTIFACT_CONTENT_CHARS)
    const noteId = input.noteId ?? null
    const source = input.source ?? 'user'
    await this.db.batch([
      this.db.prepare(
        `INSERT INTO chat_artifacts (id, user_id, conversation_id, title, content, note_id, version, created_at, updated_at)
         VALUES (?2, ?1, ?3, ?4, ?5, ?6, 1, ?7, ?7)`,
      ).bind(this.userId, id, input.conversationId, title, content, noteId, at),
      this.db.prepare(
        `INSERT INTO chat_artifact_versions
           (id, user_id, artifact_id, conversation_id, version, title, content, source, message_id, created_at)
         VALUES (?2, ?1, ?3, ?4, 1, ?5, ?6, ?7, ?8, ?9)`,
      ).bind(this.userId, newId(), id, input.conversationId, title, content, source, input.messageId ?? null, at),
    ])
    return {
      id,
      conversationId: input.conversationId,
      title,
      content,
      noteId,
      version: 1,
      createdAt: at,
      updatedAt: at,
    }
  }

async updateArtifact(
    id: string,
    patch: { title?: string, content?: string, noteId?: string | null },
    options: { source?: 'user' | 'assistant', baseVersion?: number, messageId?: string | null } = {},
  ): Promise<AssistantArtifact | null> {
    const existing = await this.getArtifact(id)
    if (!existing) return null
    if (options.baseVersion !== undefined && options.baseVersion !== existing.version) {
      throw new ArtifactVersionConflictError(existing)
    }
    const title = patch.title === undefined ? existing.title : patch.title.slice(0, MAX_ARTIFACT_TITLE_CHARS)
    const content = patch.content === undefined ? existing.content : patch.content.slice(0, MAX_ARTIFACT_CONTENT_CHARS)
    const noteId = patch.noteId === undefined ? existing.noteId : patch.noteId
    const at = Date.now()
    const contentChanged = title !== existing.title || content !== existing.content
    const assistant = options.source === 'assistant' && contentChanged
    const nextVersion = assistant ? existing.version + 1 : existing.version
    const statements: D1PreparedStatement[] = [
      // A draft restored from a backup written before versions has no head row. Writing it first keeps
      // the in-place update below from matching zero rows and leaving history without the head.
      this.db.prepare(
        `INSERT OR IGNORE INTO chat_artifact_versions
           (id, user_id, artifact_id, conversation_id, version, title, content, source, message_id, created_at)
         VALUES (?2, ?1, ?3, ?4, ?5, ?6, ?7, 'user', NULL, ?8)`,
      ).bind(this.userId, newId(), id, existing.conversationId, existing.version, existing.title, existing.content, existing.updatedAt),
    ]
    if (assistant) {
      statements.push(
        this.db.prepare(
          `INSERT INTO chat_artifact_versions
             (id, user_id, artifact_id, conversation_id, version, title, content, source, message_id, created_at)
           VALUES (?2, ?1, ?3, ?4, ?5, ?6, ?7, 'assistant', ?8, ?9)`,
        ).bind(this.userId, newId(), id, existing.conversationId, nextVersion, title, content, options.messageId ?? null, at),
      )
    } else if (contentChanged) {
      statements.push(
        this.db.prepare(
          `UPDATE chat_artifact_versions SET title = ?4, content = ?5
            WHERE user_id = ?1 AND artifact_id = ?2 AND version = ?3`,
        ).bind(this.userId, id, existing.version, title, content),
      )
    }
    statements.push(
      this.db.prepare(
        `UPDATE chat_artifacts SET title = ?3, content = ?4, note_id = ?5, version = ?6, updated_at = ?7
          WHERE user_id = ?1 AND id = ?2`,
      ).bind(this.userId, id, title, content, noteId, nextVersion, at),
    )
    // The head is always among the newest fifty: the cutoff is strictly below the version just written,
    // so this can never prune the row the artifact points at.
    const cutoff = nextVersion - MAX_ARTIFACT_VERSIONS
    if (cutoff > 0) {
      statements.push(
        this.db.prepare(
          `DELETE FROM chat_artifact_versions
            WHERE user_id = ?1 AND artifact_id = ?2 AND version <= ?3`,
        ).bind(this.userId, id, cutoff),
      )
    }
    await this.db.batch(statements)
    return { ...existing, title, content, noteId, version: nextVersion, updatedAt: at }
  }

async listArtifactVersions(artifactId: string): Promise<AssistantArtifactVersion[]> {
    const rows = await this.rows<ArtifactVersionRow>(
      `SELECT id, artifact_id, conversation_id, version, title, '' AS content, source, message_id, created_at
         FROM chat_artifact_versions
        WHERE user_id = ?1 AND artifact_id = ?2
        ORDER BY version DESC`,
      this.userId, artifactId,
    )
    if (rows.length) return rows.map((row) => toArtifactVersion(row, false))
    const artifact = await this.getArtifact(artifactId)
    if (!artifact) return []
    // The id has to be the one the row was written with: the list is the handle the history view uses to
    // read the body, and a synthetic empty id would make the first click on an old draft fail.
    const id = newId()
    await this.db.prepare(
      `INSERT OR IGNORE INTO chat_artifact_versions
         (id, user_id, artifact_id, conversation_id, version, title, content, source, message_id, created_at)
       VALUES (?2, ?1, ?3, ?4, ?5, ?6, ?7, 'import', NULL, ?8)`,
    ).bind(this.userId, id, artifact.id, artifact.conversationId, artifact.version, artifact.title, artifact.content, artifact.updatedAt).run()
    // Read the row back rather than trusting the generated id: a concurrent first read may have won the
    // insert, and the id it wrote is the only one that exists.
    const row = await this.one<ArtifactVersionRow>(
      `SELECT id, artifact_id, conversation_id, version, title, '' AS content, source, message_id, created_at
         FROM chat_artifact_versions
        WHERE user_id = ?1 AND artifact_id = ?2 AND version = ?3`,
      this.userId, artifactId, artifact.version,
    )
    return row ? [toArtifactVersion(row, false)] : []
  }

async getArtifactVersion(artifactId: string, versionId: string): Promise<AssistantArtifactVersion | null> {
    const row = await this.one<ArtifactVersionRow>(
      `SELECT ${ARTIFACT_VERSION_COLUMNS} FROM chat_artifact_versions
        WHERE user_id = ?1 AND artifact_id = ?2 AND id = ?3`,
      this.userId, artifactId, versionId,
    )
    return row ? toArtifactVersion(row, true) : null
  }

async restoreArtifactVersion(artifactId: string, versionId: string): Promise<AssistantArtifact | null> {
    const [existing, old] = await Promise.all([
      this.getArtifact(artifactId),
      this.getArtifactVersion(artifactId, versionId),
    ])
    if (!existing || !old) return null
    const at = Date.now()
    const nextVersion = existing.version + 1
    const statements: D1PreparedStatement[] = [
      this.db.prepare(
        `INSERT OR IGNORE INTO chat_artifact_versions
           (id, user_id, artifact_id, conversation_id, version, title, content, source, message_id, created_at)
         VALUES (?2, ?1, ?3, ?4, ?5, ?6, ?7, 'user', NULL, ?8)`,
      ).bind(this.userId, newId(), artifactId, existing.conversationId, existing.version, existing.title, existing.content, existing.updatedAt),
      this.db.prepare(
        `INSERT INTO chat_artifact_versions
           (id, user_id, artifact_id, conversation_id, version, title, content, source, message_id, created_at)
         VALUES (?2, ?1, ?3, ?4, ?5, ?6, ?7, 'restore', NULL, ?8)`,
      ).bind(this.userId, newId(), artifactId, existing.conversationId, nextVersion, old.title, old.content ?? '', at),
      this.db.prepare(
        `UPDATE chat_artifacts SET title = ?3, content = ?4, version = ?5, updated_at = ?6
          WHERE user_id = ?1 AND id = ?2`,
      ).bind(this.userId, artifactId, old.title, old.content ?? '', nextVersion, at),
    ]
    const cutoff = nextVersion - MAX_ARTIFACT_VERSIONS
    if (cutoff > 0) {
      statements.push(
        this.db.prepare(
          `DELETE FROM chat_artifact_versions
            WHERE user_id = ?1 AND artifact_id = ?2 AND version <= ?3`,
        ).bind(this.userId, artifactId, cutoff),
      )
    }
    await this.db.batch(statements)
    return { ...existing, title: old.title, content: old.content ?? '', version: nextVersion, updatedAt: at }
  }

async deleteArtifact(id: string): Promise<boolean> {
    const [, artifact] = await this.db.batch([
      this.db.prepare(`DELETE FROM chat_artifact_versions WHERE user_id = ?1 AND artifact_id = ?2`).bind(this.userId, id),
      this.db.prepare(`DELETE FROM chat_artifacts WHERE user_id = ?1 AND id = ?2`).bind(this.userId, id),
    ])
    return (artifact.meta?.changes ?? 0) > 0
  }
}
