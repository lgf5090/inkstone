/** Email agent rule, template, signature, search and contact management actions. */
import type { EmailSignature } from '@shared/email/model'
import { EMAIL_SIGNATURES_MAX, EMAIL_SIGNATURE_NAME_MAX_CHARS, EMAIL_SIGNATURE_TEXT_MAX_CHARS, normalizeEmailSignatures } from '@shared/email/model'
import { parseEmailContactInput, parseEmailContactPatch, parseEmailGroupInput, parseEmailGroupPatch, normalizeContactEmail } from '@shared/email/contacts'
import { EMAIL_FILTER_MAX_RULES, isBlockableSenderAddress, normalizeEmailSenderAddress, parseEmailFilterInput, parseEmailFilterPatch, type EmailFilterAction, type EmailFilterCondition } from '@shared/email/rules'
import { EMAIL_TEMPLATE_MAX, parseEmailTemplateInput, parseEmailTemplatePatch } from '@shared/email/templates'
import { EMAIL_SAVED_SEARCH_MAX, parseEmailSavedSearchInput, parseEmailSavedSearchPatch } from '@shared/email/searches'
import { ApiError } from '../lib/errors'
import { isValidId, newId } from '../lib/id'
import type { Env } from '../env'
import { getEmailAccount, readAccountSettings, updateEmailAccount } from './account-store'
import { withEmailSettingsLock } from './settings-lock'
import { addEmailGroupMember, createEmailContact, createEmailGroup, findEmailContactByEmail, findEmailGroupByName, getEmailContact, getEmailGroup, getEmailGroupWithMembers, removeEmailGroupMember, toEmailContact, toEmailGroup, updateEmailContact, updateEmailGroup } from './contacts'
import { emailMailbox } from './mailbox-stub'
import { assertEmailOwner, resolveEmailAccount } from './tools'
import { parseFilterTokenActions, parseFilterTokenConditions } from './email-agent-inspect'
import { filterDto, savedSearchDto, signatureView, templateDto } from './email-agent-views'
export async function manageEmailRuleAgent(
  env: Env,
  userId: string,
  input: {
    accountId?: string
    action: 'create' | 'update' | 'block' | 'unblock'
    filterId?: string
    name?: string
    enabled?: boolean
    conditions?: readonly string[]
    actions?: readonly string[]
    address?: string
  },
): Promise<Record<string, unknown>> {
  const account = await resolveEmailAccount(env, userId, input.accountId)
  const mailbox = emailMailbox(env, account.id)
  if (input.action === 'block' || input.action === 'unblock') {
    const address = normalizeEmailSenderAddress(input.address ?? '')
    if (!isBlockableSenderAddress(address)) throw ApiError.badRequest('The sender address is not valid')
    if (input.action === 'unblock') {
      if (!(await mailbox.removeBlockedSender(address))) throw new ApiError(404, 'not_found', 'Blocked sender not found')
      return { status: 'unblocked', address }
    }
    const added = await mailbox.addBlockedSender(address)
    if (!added) throw ApiError.badRequest('The sender address is not valid')
    return { status: 'blocked', address }
  }
  if (input.action === 'create') {
    if ((await mailbox.listFilters()).length >= EMAIL_FILTER_MAX_RULES) {
      throw new ApiError(409, 'conflict', `At most ${EMAIL_FILTER_MAX_RULES} filters are allowed`)
    }
    const filters = await mailbox.listFilters()
    const inputValue = {
      name: input.name,
      enabled: input.enabled ?? true,
      conditions: parseFilterTokenConditions(input.conditions ?? []),
      actions: parseFilterTokenActions(input.actions ?? [], await mailbox.getFolders()),
    }
    const parsed = parseEmailFilterInput(inputValue)
    if (!parsed) throw ApiError.badRequest('The filter is not valid')
    const created = await mailbox.createFilter(parsed)
    if (!created) throw new ApiError(409, 'conflict', `At most ${EMAIL_FILTER_MAX_RULES} filters are allowed`)
    return { status: 'created', filter: filterDto(created), filters: filters.length + 1 }
  }
  if (!input.filterId || !isValidId(input.filterId)) throw ApiError.badRequest('A filter id is required')
  if (!(await mailbox.getFilter(input.filterId))) throw new ApiError(404, 'not_found', 'Filter not found')
  const patch: { name?: string; enabled?: boolean; conditions?: EmailFilterCondition[]; actions?: EmailFilterAction[] } = {}
  if (input.name !== undefined) patch.name = input.name
  if (input.enabled !== undefined) patch.enabled = input.enabled
  if (input.conditions !== undefined) patch.conditions = parseFilterTokenConditions(input.conditions)
  if (input.actions !== undefined) patch.actions = parseFilterTokenActions(input.actions, await mailbox.getFolders())
  const parsed = parseEmailFilterPatch(patch)
  if (!parsed) throw ApiError.badRequest('The filter is not valid')
  const updated = await mailbox.updateFilter(input.filterId, parsed)
  if (!updated) throw new ApiError(404, 'not_found', 'Filter not found')
  return { status: 'updated', filter: filterDto(updated) }
}

export async function manageEmailTemplateAgent(
  env: Env,
  userId: string,
  input: { accountId?: string; action: 'create' | 'update'; templateId?: string; name?: string; subject?: string; body?: string },
): Promise<Record<string, unknown>> {
  const account = await resolveEmailAccount(env, userId, input.accountId)
  const mailbox = emailMailbox(env, account.id)
  if (input.action === 'create') {
    if ((await mailbox.countTemplates()) >= EMAIL_TEMPLATE_MAX) throw new ApiError(409, 'conflict', `At most ${EMAIL_TEMPLATE_MAX} templates are allowed`)
    const parsed = parseEmailTemplateInput({ name: input.name, subject: input.subject ?? '', body: input.body ?? '' })
    if (!parsed) throw ApiError.badRequest('The template is not valid')
    const created = await mailbox.createTemplate(parsed)
    if (!created) throw new ApiError(409, 'conflict', 'A template with that name already exists')
    return { status: 'created', template: templateDto(created) }
  }
  if (!input.templateId || !isValidId(input.templateId)) throw ApiError.badRequest('A template id is required')
  const patch: { name?: string; subject?: string; body?: string } = {}
  if (input.name !== undefined) patch.name = input.name
  if (input.subject !== undefined) patch.subject = input.subject
  if (input.body !== undefined) patch.body = input.body
  const parsed = parseEmailTemplatePatch(patch)
  if (!parsed) throw ApiError.badRequest('The template is not valid')
  const updated = await mailbox.updateTemplate(input.templateId, parsed)
  if (!updated) throw new ApiError(404, 'not_found', 'Template not found')
  return { status: 'updated', template: templateDto(updated) }
}

export async function manageEmailSignatureAgent(
  env: Env,
  userId: string,
  input: {
    accountId?: string
    action: 'create' | 'update' | 'default' | 'toggle'
    signatureId?: string
    name?: string
    text?: string
  },
): Promise<Record<string, unknown>> {
  const account = await resolveEmailAccount(env, userId, input.accountId)
  return withEmailSettingsLock(env, account.id, async () => {
    const fresh = await getEmailAccount(env.DB, userId, account.id)
    if (!fresh) throw new ApiError(404, 'email_account_not_found', 'Mailbox not found')
    const settings = readAccountSettings(fresh.settings)
    const current = normalizeEmailSignatures(settings)
    const signatures = current.signatures.map((signature) => ({ ...signature }))
    const signatureId = input.signatureId
    const targetIndex = signatureId ? signatures.findIndex((signature) => signature.id === signatureId) : -1
    if (input.action !== 'create' && targetIndex < 0) throw new ApiError(404, 'not_found', 'Signature not found')
    if (input.action === 'create') {
      if (signatures.length >= EMAIL_SIGNATURES_MAX) throw new ApiError(409, 'conflict', `At most ${EMAIL_SIGNATURES_MAX} signatures are allowed`)
      const name = (input.name ?? '').trim()
      if (!name || name.length > EMAIL_SIGNATURE_NAME_MAX_CHARS) throw ApiError.badRequest('A signature name is required')
      const text = input.text ?? ''
      if (text.length > EMAIL_SIGNATURE_TEXT_MAX_CHARS) throw ApiError.badRequest('The signature text is too long')
      const created: EmailSignature = { id: newId(), name, text, enabled: true }
      signatures.push(created)
      settings.signatures = signatures
      if (!current.defaultId) settings.defaultSignatureId = created.id
      const saved = await updateEmailAccount(env.DB, userId, fresh.id, { settings })
      if (!saved) throw new ApiError(404, 'email_account_not_found', 'Mailbox not found')
      return { status: 'created', signature: created, ...signatureView(readAccountSettings(saved.settings)) }
    }
  const target = signatures[targetIndex]!
  if (input.action === 'update') {
    if (input.name !== undefined) {
      const name = input.name.trim()
      if (!name || name.length > EMAIL_SIGNATURE_NAME_MAX_CHARS) throw ApiError.badRequest('A signature name is required')
      target.name = name
    }
    if (input.text !== undefined) {
      if (input.text.length > EMAIL_SIGNATURE_TEXT_MAX_CHARS) throw ApiError.badRequest('The signature text is too long')
      target.text = input.text
    }
  } else if (input.action === 'default') {
    target.enabled = true
    settings.defaultSignatureId = target.id
  } else {
    target.enabled = !target.enabled
    if (!target.enabled && current.defaultId === target.id) settings.defaultSignatureId = undefined
  }
  settings.signatures = signatures
  const saved = await updateEmailAccount(env.DB, userId, fresh.id, { settings })
  if (!saved) throw new ApiError(404, 'email_account_not_found', 'Mailbox not found')
  return { status: input.action, signature: target, ...signatureView(readAccountSettings(saved.settings)) }
  })
}

export async function manageEmailSearchAgent(
  env: Env,
  userId: string,
  input: { accountId?: string; action: 'create' | 'update'; searchId?: string; name?: string; query?: string },
): Promise<Record<string, unknown>> {
  const account = await resolveEmailAccount(env, userId, input.accountId)
  const mailbox = emailMailbox(env, account.id)
  if (input.action === 'create') {
    if ((await mailbox.countSavedSearches()) >= EMAIL_SAVED_SEARCH_MAX) {
      throw new ApiError(409, 'conflict', `At most ${EMAIL_SAVED_SEARCH_MAX} saved searches are allowed`)
    }
    const parsed = parseEmailSavedSearchInput({ name: input.name, query: input.query })
    if (!parsed) throw ApiError.badRequest('The saved search is not valid')
    const created = await mailbox.createSavedSearch(parsed)
    if (!created) throw new ApiError(409, 'conflict', 'A saved search with this name already exists')
    return { status: 'created', search: savedSearchDto(created) }
  }
  if (!input.searchId || !isValidId(input.searchId)) throw ApiError.badRequest('A saved search id is required')
  const patch: { name?: string; query?: string } = {}
  if (input.name !== undefined) patch.name = input.name
  if (input.query !== undefined) patch.query = input.query
  const parsed = parseEmailSavedSearchPatch(patch)
  if (!parsed) throw ApiError.badRequest('The saved search is not valid')
  const updated = await mailbox.updateSavedSearch(input.searchId, parsed)
  if (!updated) throw new ApiError(409, 'conflict', 'The saved search could not be updated')
  return { status: 'updated', search: savedSearchDto(updated) }
}

export async function manageEmailContactAgent(
  env: Env,
  userId: string,
  input: {
    action: 'create' | 'update' | 'group_create' | 'group_update' | 'group_add' | 'group_remove'
    contactId?: string
    groupId?: string
    email?: string
    name?: string
    company?: string
    notes?: string
    starred?: boolean
    pinned?: boolean
    avatar?: string
    description?: string
  },
): Promise<Record<string, unknown>> {
  await assertEmailOwner(env, userId)
  if (input.action === 'create') {
    const parsed = parseEmailContactInput({
      email: input.email,
      name: input.name ?? '',
      company: input.company ?? '',
      notes: input.notes ?? '',
      starred: input.starred ?? false,
      pinned: input.pinned ?? false,
      avatar: input.avatar ?? '',
    })
    if (!parsed) throw ApiError.badRequest('The contact is not valid')
    if (await findEmailContactByEmail(env.DB, userId, normalizeContactEmail(parsed.email))) {
      throw new ApiError(409, 'email_contact_exists', 'That email address is already saved')
    }
    const created = await createEmailContact(env.DB, userId, parsed)
    return { status: 'created', contact: toEmailContact(created) }
  }
  if (input.action === 'update') {
    if (!input.contactId || !isValidId(input.contactId)) throw ApiError.badRequest('A contact id is required')
    if (!(await getEmailContact(env.DB, userId, input.contactId))) throw new ApiError(404, 'not_found', 'Contact not found')
    const patch = parseEmailContactPatch({
      ...(input.email !== undefined ? { email: input.email } : {}),
      ...(input.name !== undefined ? { name: input.name } : {}),
      ...(input.company !== undefined ? { company: input.company } : {}),
      ...(input.notes !== undefined ? { notes: input.notes } : {}),
      ...(input.starred !== undefined ? { starred: input.starred } : {}),
      ...(input.pinned !== undefined ? { pinned: input.pinned } : {}),
      ...(input.avatar !== undefined ? { avatar: input.avatar } : {}),
    })
    if (!patch) throw ApiError.badRequest('The contact is not valid')
    if (patch.email !== undefined) {
      const existing = await findEmailContactByEmail(env.DB, userId, normalizeContactEmail(patch.email))
      if (existing && existing.id !== input.contactId) throw new ApiError(409, 'email_contact_exists', 'That email address is already saved')
    }
    const updated = await updateEmailContact(env.DB, userId, input.contactId, patch)
    if (!updated) throw new ApiError(404, 'not_found', 'Contact not found')
    return { status: 'updated', contact: toEmailContact(updated) }
  }
  if (input.action === 'group_create') {
    const parsed = parseEmailGroupInput({ name: input.name, description: input.description ?? '', starred: input.starred ?? false, pinned: input.pinned ?? false, avatar: input.avatar ?? '' })
    if (!parsed) throw ApiError.badRequest('The group is not valid')
    if (await findEmailGroupByName(env.DB, userId, parsed.name)) throw new ApiError(409, 'email_group_exists', 'A group with that name already exists')
    const created = await createEmailGroup(env.DB, userId, parsed)
    return { status: 'created', group: { ...toEmailGroup(created), members: [] } }
  }
  if (!input.groupId || !isValidId(input.groupId)) throw ApiError.badRequest('A group id is required')
  if (!(await getEmailGroup(env.DB, userId, input.groupId))) throw new ApiError(404, 'not_found', 'Group not found')
  if (input.action === 'group_update') {
    const patch = parseEmailGroupPatch({
      ...(input.name !== undefined ? { name: input.name } : {}),
      ...(input.description !== undefined ? { description: input.description } : {}),
      ...(input.starred !== undefined ? { starred: input.starred } : {}),
      ...(input.pinned !== undefined ? { pinned: input.pinned } : {}),
      ...(input.avatar !== undefined ? { avatar: input.avatar } : {}),
    })
    if (!patch) throw ApiError.badRequest('The group is not valid')
    if (patch.name !== undefined) {
      const existing = await findEmailGroupByName(env.DB, userId, patch.name)
      if (existing && existing.id !== input.groupId) throw new ApiError(409, 'email_group_exists', 'A group with that name already exists')
    }
    const updated = await updateEmailGroup(env.DB, userId, input.groupId, patch)
    if (!updated) throw new ApiError(404, 'not_found', 'Group not found')
    const group = await getEmailGroupWithMembers(env.DB, userId, input.groupId)
    return { status: 'updated', group }
  }
  if (!input.contactId || !isValidId(input.contactId)) throw ApiError.badRequest('A contact id is required')
  if (!(await getEmailContact(env.DB, userId, input.contactId))) throw new ApiError(404, 'not_found', 'Contact not found')
  if (input.action === 'group_add') {
    await addEmailGroupMember(env.DB, userId, input.groupId, input.contactId)
    return { status: 'added', groupId: input.groupId, contactId: input.contactId }
  }
  if (!(await removeEmailGroupMember(env.DB, userId, input.groupId, input.contactId))) {
    throw new ApiError(404, 'not_found', 'Group member not found')
  }
  return { status: 'removed', groupId: input.groupId, contactId: input.contactId }
}
