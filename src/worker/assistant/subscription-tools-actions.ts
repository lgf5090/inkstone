/** Subscription action tool definitions. */
import { ToolError, type ToolDefinition } from './tool-contract'
import { listChannels } from '../subscriptions/settings'
import { quoted, tool } from './tool-kit'
import { subscriptionAccess, presentSubscription, resolveSubscriptionOrThrow } from './subscription-tool-support'
export const SUBSCRIPTION_ACTION_TOOLS: ToolDefinition[] = [
  tool({
      name: 'add_subscription_label',
      permission: 'write',
      maxCallsPerTurn: 3,
      description: 'Register a type or category name so it is offered when the reader types it, without attaching it to any subscription yet. A plan that already uses the name registers it on save, so this is for the list itself.',
      fields: {
        kind: { type: 'string', enum: ['type', 'category'] },
        name: { type: 'string', minLength: 1, maxLength: 40 },
      },
      async run(args, ctx) {
        const { store } = await subscriptionAccess(ctx)
        const kind = args.kind === 'category' ? 'category' : 'type'
        await store.registerLabels(kind, String(args.name))
        const labels = await store.listLabels(kind)
        const named = labels.find((entry) => entry.name.toLocaleLowerCase() === String(args.name).trim().toLocaleLowerCase())
        if (!named) throw new ToolError(`"${String(args.name).slice(0, 40)}" was not registered — the app rejects names that are empty or too long.`)
        return { kind, label: named, total: labels.length }
      },
    }),
  tool({
      name: 'rename_subscription_label',
      permission: 'write',
      maxCallsPerTurn: 2,
      description: 'Rename a type or category everywhere it is used: the registry entry and every subscription carrying it. Refused when the new name is already taken, because merging two names is a different decision than renaming one.',
      fields: {
        kind: { type: 'string', enum: ['type', 'category'] },
        name: { type: 'string', minLength: 1, maxLength: 40 },
        to: { type: 'string', minLength: 1, maxLength: 40 },
      },
      async run(args, ctx) {
        const { store } = await subscriptionAccess(ctx)
        const kind = args.kind === 'category' ? 'category' : 'type'
        const renamed = await store.renameLabel(kind, String(args.name), String(args.to))
        if (!renamed) {
          throw new ToolError(`"${String(args.name).slice(0, 40)}" was not renamed to "${String(args.to).slice(0, 40)}". The target name may already exist, or the two names are the same.`)
        }
        const labels = await store.listLabels(kind)
        return { kind, total: labels.length, labels: labels.map((entry) => entry.name) }
      },
    }),
  tool({
      name: 'remove_subscription_label',
      permission: 'write',
      maxCallsPerTurn: 2,
      description: 'Take a type or category out of the registry, so it stops being suggested. Subscriptions that were using it keep the word they hold — this does not edit any plan — and re-registering the name brings its icon and colour back.',
      fields: {
        kind: { type: 'string', enum: ['type', 'category'] },
        name: { type: 'string', minLength: 1, maxLength: 40 },
      },
      async run(args, ctx) {
        const { store } = await subscriptionAccess(ctx)
        const kind = args.kind === 'category' ? 'category' : 'type'
        const removed = await store.removeLabel(kind, String(args.name))
        const labels = await store.listLabels(kind)
        return {
          kind,
          removed,
          total: labels.length,
          note: removed ? undefined : `Nothing registered is called "${String(args.name).slice(0, 40)}".`,
        }
      },
    }),
  tool({
      name: 'restore_subscription',
      permission: 'write',
      maxCallsPerTurn: 3,
      description: 'Put a subscription back from the trash. Its payment history and reminders were kept, so this returns it exactly as it was.',
      fields: { ref: { type: 'string', minLength: 1, maxLength: 120 } },
      async run(args, ctx) {
        const { store, context } = await subscriptionAccess(ctx)
        const wanted = String(args.ref).trim()
        const trashed = await store.list(context, 'trash')
        const folded = wanted.toLocaleLowerCase()
        const match = trashed.find((item) => item.id === wanted)
          ?? trashed.find((item) => item.name.toLocaleLowerCase() === folded)
        if (!match) {
          // Naming what is actually there turns a dead end into one more call. A count alone left the model
          // reporting "nothing was deleted" about a trash that held one subscription it could not see.
          const names = trashed.slice(0, 10).map((item) => item.name)
          throw new ToolError(trashed.length === 0
            ? 'The trash is empty, so there is nothing to restore.'
            : `Nothing in the trash matches "${wanted.slice(0, 80)}". The trash holds ${trashed.length}: ${names.join(', ')}${trashed.length > names.length ? ', …' : ''}. Pass one of those names, or list with status "trash".`)
        }
        const restored = await store.restore(match.id, context)
        if (!restored) throw new ToolError('That subscription could not be restored.')
        return { restored: presentSubscription(restored.item, context.timezone) }
      },
    }),
  tool({
      name: 'delete_subscription',
      permission: 'destructive',
      maxCallsPerTurn: 3,
      description: 'Propose moving a subscription to the trash. Nothing is removed until the reader approves it, and the trash keeps the payment history so it can be undone afterwards.',
      fields: { ref: { type: 'string', minLength: 1, maxLength: 120 } },
      async prepare(args, ctx) {
        const { detail } = await resolveSubscriptionOrThrow(args.ref, ctx)
        return { targetId: detail.item.id, targetLabel: quoted(detail.item.name) }
      },
      async commit(targetId, ctx) {
        const { store, context } = await subscriptionAccess(ctx)
        const done = await store.trash(targetId, context)
        if (!done) throw new ToolError('This subscription no longer exists.')
        return { trashed: true, note: 'It is in the trash and can be restored.' }
      },
    }),
  tool({
      name: 'purge_subscription',
      permission: 'destructive',
      maxCallsPerTurn: 2,
      description: 'Erase one subscription that is already in the trash, together with its whole payment history. This cannot be undone, so it only accepts a plan the reader has already trashed — `delete_subscription` is the verb that puts one there.',
      fields: { ref: { type: 'string', minLength: 1, maxLength: 120 } },
      async prepare(args, ctx) {
        const { store, context } = await subscriptionAccess(ctx)
        const wanted = String(args.ref).trim()
        const folded = wanted.toLocaleLowerCase()
        const trashed = await store.list(context, 'trash')
        const match = trashed.find((item) => item.id === wanted) ?? trashed.find((item) => item.name.toLocaleLowerCase() === folded)
        if (!match) {
          throw new ToolError(trashed.length === 0
            ? 'The trash is empty, so there is nothing to erase. Moving a plan to the trash is `delete_subscription`.'
            : `Nothing in the trash matches "${wanted.slice(0, 80)}". The trash holds ${trashed.length}: ${trashed.slice(0, 10).map((item) => item.name).join(', ')}.`)
        }
        return { targetId: match.id, targetLabel: quoted(match.name) }
      },
      async commit(targetId, ctx) {
        const { store } = await subscriptionAccess(ctx)
        const erased = await store.purge(targetId)
        if (!erased) throw new ToolError('That subscription is no longer in the trash, so nothing was erased.')
        return { purged: true, note: 'The plan and its receipts are gone for good.' }
      },
    }),
  tool({
      name: 'empty_subscription_trash',
      permission: 'destructive',
      maxCallsPerTurn: 1,
      description: 'Erase every subscription in the trash at once, with their payment histories. The approval card names how many are about to go, because this is the one deletion in the app that no longer has a way back.',
      fields: {},
      async prepare(_args, ctx) {
        const { store, context } = await subscriptionAccess(ctx)
        const trashed = await store.list(context, 'trash')
        if (!trashed.length) throw new ToolError('The trash is already empty.')
        const names = trashed.slice(0, 5).map((item) => item.name).join(', ')
        return {
          targetId: String(trashed.length),
          targetLabel: `${trashed.length} subscription${trashed.length === 1 ? '' : 's'}: ${names}${trashed.length > 5 ? ', …' : ''}`,
        }
      },
      async commit(targetId, ctx) {
        const { store } = await subscriptionAccess(ctx)
        const purged = await store.emptyTrash()
        if (purged === 0) return { purged: 0, note: 'Nothing was erased — the trash was emptied first.' }
        if (String(purged) !== targetId) {
          return { purged, note: `${targetId} were on the card the reader approved; ${purged} went. The list changed in between.` }
        }
        return { purged, note: 'Every trashed plan and its receipts are gone for good.' }
      },
    }),
  tool({
      name: 'subscription_channels',
      permission: 'read',
      maxCallsPerTurn: 2,
      description: 'Which notification channels the account has set up, which are switched on, and whether the last test through each one worked. A reader asking "will I actually be told", "why did nothing arrive", or "which app is this pushing to" is asking about this. Only a redacted hint is ever returned — a token, password or device key never leaves the server.',
      fields: {},
      async run(_args, ctx) {
        const channels = await listChannels(ctx.env.DB, ctx.store.userId)
        const configured = channels.filter((channel) => channel.configured || channel.enabled)
        return {
          enabledCount: channels.filter((channel) => channel.enabled).length,
          // A channel with no row is not a thing the reader set up, so the ten defaults are not listed at them.
          channels: configured.map((channel) => ({
            kind: channel.kind,
            enabled: channel.enabled,
            configured: channel.configured,
            hint: channel.hint,
            lastTest: channel.lastTestStatus
              ? { status: channel.lastTestStatus, at: channel.lastTestAt, error: channel.lastTestError || undefined }
              : null,
          })),
          note: configured.length === 0
            ? 'No channel is configured, so reminders are computed and logged but nothing is delivered.'
            : undefined,
        }
      },
    })
]
