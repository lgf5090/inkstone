/** Email agent folder, tag and message tagging actions. */
import type { EmailFolder, EmailTag } from '@shared/email/model'
import { EMAIL_FOLDER_DEPTH_MAX, emailFolderDepthAllowed, emailFolderNameTaken, emailFolderSubtreeHeight, emailFolderWouldCycle } from '@shared/email/folders'
import { ApiError } from '../lib/errors'
import { isValidId } from '../lib/id'
import type { Env } from '../env'
import { emailMailbox } from './mailbox-stub'
import type { TagRow } from './mailbox-store'
import { resolveEmailAccount } from './tools'
import { folderDto, folderRefs, matchFolder, readColor, readFolderName, readTagPath, tagDto } from './email-agent-views'
export async function createEmailFolderAgent(
  env: Env,
  userId: string,
  input: { accountId?: string; name: unknown; parentId?: unknown; color?: unknown },
): Promise<EmailFolder> {
  const account = await resolveEmailAccount(env, userId, input.accountId)
  const mailbox = emailMailbox(env, account.id)
  const name = readFolderName(input.name)
  const folders = await mailbox.getFolders()
  let parentId: string | null = null
  if (input.parentId !== undefined && input.parentId !== null && input.parentId !== '') {
    if (typeof input.parentId !== 'string') throw ApiError.badRequest('The parent folder is not valid')
    const parent = matchFolder(folders, input.parentId)
    if (!parent) throw new ApiError(404, 'email_folder_not_found', 'Parent folder not found')
    parentId = parent.id
  }
  const refs = folderRefs(folders)
  if (!emailFolderDepthAllowed(refs, parentId)) throw ApiError.badRequest(`Folder nesting is limited to ${EMAIL_FOLDER_DEPTH_MAX} levels`)
  if (emailFolderNameTaken(refs, parentId, name)) throw new ApiError(409, 'email_folder_exists', 'A folder with that name already exists')
  const created = await mailbox.createFolder(name, parentId, readColor(input.color))
  if (!created) throw new ApiError(409, 'email_folder_exists', 'A folder with that name already exists')
  return folderDto(created)
}

export async function updateEmailFolderAgent(
  env: Env,
  userId: string,
  input: { accountId?: string; folderId: string; name?: unknown; parentId?: unknown; color?: unknown; sortOrder?: unknown },
): Promise<EmailFolder> {
  const account = await resolveEmailAccount(env, userId, input.accountId)
  const mailbox = emailMailbox(env, account.id)
  const folders = await mailbox.getFolders()
  const folder = matchFolder(folders, input.folderId)
  if (!folder) throw new ApiError(404, 'email_folder_not_found', 'Folder not found')
  if (!folder.is_deletable) throw new ApiError(400, 'email_folder_reserved', 'System folders cannot be changed')
  const patch: { name?: string; parentId?: string | null; color?: string | null; sortOrder?: number } = {}
  if (input.name !== undefined) patch.name = readFolderName(input.name)
  if (input.parentId !== undefined) {
    if (input.parentId === null || input.parentId === '') patch.parentId = null
    else if (typeof input.parentId === 'string') {
      const parent = matchFolder(folders, input.parentId)
      if (!parent) throw new ApiError(404, 'email_folder_not_found', 'Parent folder not found')
      patch.parentId = parent.id
    } else throw ApiError.badRequest('The parent folder is not valid')
  }
  if (input.color !== undefined) patch.color = readColor(input.color)
  if (input.sortOrder !== undefined) {
    if (typeof input.sortOrder !== 'number' || !Number.isSafeInteger(input.sortOrder) || input.sortOrder < 0 || input.sortOrder > 1_000_000) {
      throw ApiError.badRequest('The sort order must be a non-negative integer')
    }
    patch.sortOrder = input.sortOrder
  }
  if (!Object.keys(patch).length) throw ApiError.badRequest('No folder changes were supplied')
  const refs = folderRefs(folders)
  if (patch.parentId !== undefined) {
    if (emailFolderWouldCycle(refs, folder.id, patch.parentId)) throw ApiError.badRequest('A folder cannot be moved inside itself')
    if (!emailFolderDepthAllowed(refs, patch.parentId, emailFolderSubtreeHeight(refs, folder.id))) {
      throw ApiError.badRequest(`Folder nesting is limited to ${EMAIL_FOLDER_DEPTH_MAX} levels`)
    }
  }
  const nextParent = patch.parentId !== undefined ? patch.parentId : folder.parent_id ?? null
  const nextName = patch.name ?? folder.name
  if (emailFolderNameTaken(refs, nextParent, nextName, folder.id)) {
    throw new ApiError(409, 'email_folder_exists', 'A folder with that name already exists')
  }
  const updated = await mailbox.updateFolder(folder.id, patch)
  if (!updated) throw new ApiError(409, 'email_folder_exists', 'The folder could not be updated')
  return folderDto(updated)
}

export async function createEmailTagAgent(
  env: Env,
  userId: string,
  input: { accountId?: string; name: unknown; color?: unknown },
): Promise<EmailTag> {
  const account = await resolveEmailAccount(env, userId, input.accountId)
  const name = readTagPath(input.name)
  const created = await emailMailbox(env, account.id).createTag(name, readColor(input.color))
  if (!created) throw new ApiError(409, 'conflict', 'A tag with that name already exists')
  return tagDto(created)
}

export async function updateEmailTagAgent(
  env: Env,
  userId: string,
  input: { accountId?: string; tagId: string; name?: unknown; color?: unknown },
): Promise<EmailTag> {
  const account = await resolveEmailAccount(env, userId, input.accountId)
  const mailbox = emailMailbox(env, account.id)
  const tag = isValidId(input.tagId) ? await mailbox.getTag(input.tagId) : null
  if (!tag) throw new ApiError(404, 'not_found', 'Tag not found')
  const patch: { name?: string; color?: string | null } = {}
  if (input.name !== undefined) patch.name = readTagPath(input.name)
  if (input.color !== undefined) patch.color = readColor(input.color)
  if (!Object.keys(patch).length) throw ApiError.badRequest('No tag changes were supplied')
  const updated = await mailbox.updateTag(tag.id, patch)
  if (!updated) throw new ApiError(409, 'conflict', 'A tag with that name already exists')
  return tagDto(updated)
}

export async function tagEmailAgent(
  env: Env,
  userId: string,
  input: { accountId?: string; emailId: string; tagId?: string; name?: string; remove?: boolean },
): Promise<{ emailId: string; tagId: string; attached: boolean }> {
  const account = await resolveEmailAccount(env, userId, input.accountId)
  const mailbox = emailMailbox(env, account.id)
  if (!(await mailbox.getEmail(input.emailId))) throw new ApiError(404, 'email_message_not_found', 'Email not found')
  let tag: TagRow | null = null
  if (input.tagId !== undefined) {
    if (!isValidId(input.tagId)) throw new ApiError(404, 'not_found', 'Tag not found')
    tag = await mailbox.getTag(input.tagId)
  } else if (input.name !== undefined) {
    const path = readTagPath(input.name)
    tag = await mailbox.findTagByPath(path)
    if (!tag) {
      const ancestors = path.split('/').slice(0, -1)
      if (ancestors.length) {
        const done = await mailbox.attachTagPaths(input.emailId, [path])
        if (!done.length) throw new ApiError(404, 'not_found', 'The tag could not be created')
        tag = await mailbox.findTagByPath(path)
      } else {
        tag = await mailbox.createTag(path)
      }
    }
  }
  if (!tag) throw ApiError.badRequest('Name a tag id or tag path')
  const attached = input.remove
    ? await mailbox.detachTag(input.emailId, tag.id)
    : await mailbox.attachTag(input.emailId, tag.id)
  if (!attached && !input.remove) throw new ApiError(404, 'not_found', 'The tag could not be attached')
  return { emailId: input.emailId, tagId: tag.id, attached: !input.remove }
}
