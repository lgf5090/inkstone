import { ApiError } from '../lib/errors'

export type BlogErrorCode =
  | 'taxonomy_kind_invalid' | 'taxonomy_name_required' | 'taxonomy_in_use' | 'taxonomy_item_missing'
  | 'collection_item_missing' | 'collection_field_required' | 'collection_value_too_large'
  | 'media_storage_unavailable' | 'media_too_large' | 'media_type_not_allowed' | 'media_missing' | 'media_in_use'
  | 'page_title_required' | 'page_missing'
  | 'blog_content_changed' | 'blog_not_published' | 'blog_post_missing' | 'blog_note_missing' | 'blog_note_deleted'
  | 'blog_snapshot_note_mismatch' | 'blog_embed_missing' | 'blog_embed_protected' | 'blog_embed_changed'
  | 'blog_r2_unavailable' | 'blog_alias_conflict' | 'blog_published_at_required'
  | 'comment_invalid' | 'comment_too_long' | 'comment_closed' | 'comment_replies_disabled'
  | 'comment_parent_missing' | 'comment_queue_full'
  | 'newsletter_invalid_email' | 'newsletter_missing'
  | 'newsletter_not_pending' | 'newsletter_origin_missing' | 'friend_category_missing'
  | 'newsletter_sender_missing' | 'newsletter_no_subscribers' | 'newsletter_campaign_missing'
  | 'newsletter_campaign_invalid'
  | 'blog_revision_missing' | 'blog_revision_not_publishable'

export class BlogError extends Error {
  constructor(readonly code: BlogErrorCode) {
    super(code)
    this.name = 'BlogError'
  }
}

const BLOG_ERROR_MESSAGES: Record<BlogErrorCode, string> = {
  taxonomy_kind_invalid: 'Invalid taxonomy kind',
  taxonomy_name_required: 'A name is required',
  taxonomy_in_use: 'Move the posts that use this taxonomy first',
  taxonomy_item_missing: 'The selected taxonomy does not exist',
  collection_item_missing: 'Item not found',
  collection_field_required: 'Fill in the required fields',
  collection_value_too_large: 'One of the fields is too large',
  media_storage_unavailable: 'Blog storage is not configured',
  media_too_large: 'Files must be at most 10 MiB',
  media_type_not_allowed: 'This file type is not allowed',
  media_missing: 'Media not found',
  media_in_use: 'This asset is still referenced by a post',
  page_title_required: 'A page title is required',
  page_missing: 'Page not found',
  blog_content_changed: 'The note changed after the snapshot was rendered',
  blog_not_published: 'Set isPublished in the note before publishing',
  blog_post_missing: 'Post or note not found',
  blog_note_missing: 'Post or note not found',
  blog_note_deleted: 'The note is in the trash',
  blog_snapshot_note_mismatch: 'The snapshot belongs to another note',
  blog_embed_missing: 'An embedded note is no longer published',
  blog_embed_protected: 'An embedded note is protected or scheduled',
  blog_embed_changed: 'An embedded note changed after the snapshot was rendered',
  blog_r2_unavailable: 'Blog storage is not configured',
  blog_alias_conflict: 'Another post already uses this alias',
  blog_published_at_required: 'A published or scheduled post requires a publication date',
  comment_invalid: 'The comment fields are invalid',
  comment_too_long: 'The comment is too long',
  comment_closed: 'Comments are closed on this post',
  comment_replies_disabled: 'Replies are turned off',
  comment_parent_missing: 'The comment being replied to is gone',
  comment_queue_full: 'The comment queue is full',
  newsletter_invalid_email: 'Enter a valid email address',
  newsletter_missing: 'Subscriber not found',
  newsletter_not_pending: 'Only a pending subscriber needs a confirmation link',
  newsletter_origin_missing: 'Set BLOG_PUBLIC_ORIGIN or the blog site URL first',
  newsletter_sender_missing: 'Configure an email sender before creating a campaign',
  newsletter_no_subscribers: 'There are no confirmed subscribers to send to',
  newsletter_campaign_missing: 'Newsletter campaign not found',
  newsletter_campaign_invalid: 'Enter a campaign subject and message',
  blog_revision_missing: 'Snapshot revision not found',
  blog_revision_not_publishable: 'Only a published or scheduled post can restore a snapshot',
  friend_category_missing: 'Friend category not found',
}

export function mapBlogError(error: unknown): never {
  if (!(error instanceof BlogError)) throw error
  switch (error.code) {
    case 'taxonomy_kind_invalid':
    case 'taxonomy_name_required':
    case 'taxonomy_item_missing':
    case 'collection_field_required':
    case 'collection_value_too_large':
    case 'page_title_required':
    case 'blog_not_published':
    case 'blog_snapshot_note_mismatch':
    case 'blog_published_at_required':
    case 'comment_invalid':
    case 'comment_too_long':
    case 'comment_closed':
    case 'comment_replies_disabled':
    case 'comment_parent_missing':
    case 'newsletter_invalid_email':
    case 'newsletter_no_subscribers':
    case 'newsletter_campaign_invalid':
    case 'blog_revision_not_publishable':
      throw ApiError.badRequest(BLOG_ERROR_MESSAGES[error.code])
    case 'blog_post_missing':
    case 'blog_note_missing':
    case 'collection_item_missing':
    case 'media_missing':
    case 'page_missing':
    case 'newsletter_missing':
    case 'newsletter_campaign_missing':
    case 'blog_revision_missing':
    case 'friend_category_missing':
      throw ApiError.notFound(BLOG_ERROR_MESSAGES[error.code])
    case 'taxonomy_in_use':
    case 'media_in_use':
    case 'blog_note_deleted':
    case 'blog_content_changed':
    case 'blog_embed_missing':
    case 'blog_embed_protected':
    case 'blog_embed_changed':
    case 'blog_alias_conflict':
    case 'newsletter_not_pending':
      throw ApiError.conflict(BLOG_ERROR_MESSAGES[error.code])
    case 'media_too_large':
      throw ApiError.tooLarge(BLOG_ERROR_MESSAGES[error.code])
    case 'media_type_not_allowed':
      throw new ApiError(415, 'bad_request', BLOG_ERROR_MESSAGES[error.code])
    case 'media_storage_unavailable':
    case 'blog_r2_unavailable':
      throw new ApiError(503, 'storage_unavailable', BLOG_ERROR_MESSAGES[error.code])
    case 'newsletter_origin_missing':
    case 'newsletter_sender_missing':
      throw new ApiError(503, 'server_misconfigured', BLOG_ERROR_MESSAGES[error.code])
    case 'comment_queue_full':
      throw new ApiError(429, 'too_many_attempts', BLOG_ERROR_MESSAGES[error.code])
  }
}
