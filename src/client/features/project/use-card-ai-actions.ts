import { useState, type Dispatch, type SetStateAction } from 'react'
import type { ProjectCard, ProjectComment, ProjectContent } from '@shared/project/model'
import { t } from '../../lib/i18n'
import type { ToastInput } from '../../store/ui'
import { sendForAnswerDetailed } from "@/features/assistant-client/index"
import { createCardComment, createProjectCard } from './api'

const AI_SPLIT_LIMIT = 10
const AI_SPLIT_CONCURRENCY = 3

export interface UseCardAiActionsOptions {
  card: Pick<ProjectCard, 'id' | 'boardId' | 'title'>
  blocks: ProjectContent[]
  comments: ProjectComment[] | null
  answerIn: string
  onRefresh: () => void
  toast: (input: ToastInput) => unknown
  setComments: Dispatch<SetStateAction<ProjectComment[] | null>>
}

export function useCardAiActions({ card, blocks, comments, answerIn, onRefresh, toast, setComments }: UseCardAiActionsOptions) {
  const [aiSplitting, setAiSplitting] = useState(false)
  const splitSubtasksWithAi = async () => {
    if (aiSplitting || !card.title.trim()) return
    setAiSplitting(true)
    try {
      const context = blocks.filter((b) => b.title).map((b) => b.title).join('\n')
      const promptText = `${answerIn} Break down the following project task into 3 to 5 concise actionable subtask titles. Return ONLY the subtask titles, one per line, without numbering, bullets, asterisks or markdown prefixes:\nTask: ${card.title}${context ? `\nContext:\n${context}` : ''}`
      const res = await sendForAnswerDetailed(promptText)
      if (res.status === 'ok') {
        const lines = res.text
          .split('\n')
          .map((l) => l.replace(/^[-*•0-9.)\s]+/, '').trim())
          .filter(Boolean)
          .slice(0, AI_SPLIT_LIMIT)
        if (lines.length === 0) {
          toast({ title: t('project.card.ai_split_failed'), tone: 'danger' })
          return
        }
        let created = 0
        let failed = 0
        let next = 0
        const workers = Array.from({ length: Math.min(AI_SPLIT_CONCURRENCY, lines.length) }, async () => {
          while (next < lines.length) {
            const subTitle = lines[next++]!
            try {
              await createProjectCard(card.boardId, { title: subTitle, parentId: card.id })
              created += 1
            } catch {
              failed += 1
            }
          }
        })
        await Promise.all(workers)
        if (created > 0) onRefresh()
        if (failed > 0) {
          toast({
            title: created > 0 ? t('project.card.ai_split_partial', { created, failed }) : t('project.card.ai_split_failed'),
            tone: 'danger',
          })
        }
      } else {
        toast({ title: t('project.card.ai_split_failed'), tone: 'danger' })
      }
    } catch {
      toast({ title: t('project.card.ai_split_failed'), tone: 'danger' })
    } finally {
      setAiSplitting(false)
    }
  }

  const [aiSummarizing, setAiSummarizing] = useState(false)
  const summarizeCardWithAi = async () => {
    if (aiSummarizing) return
    setAiSummarizing(true)
    try {
      const parts = [
        `Card title: ${card.title}`,
        blocks.length ? `Content:\n${blocks.map((b) => `- ${b.title}`).join('\n')}` : '',
        comments?.length ? `Comments:\n${comments.map((c) => `- ${c.body}`).join('\n')}` : '',
      ].filter(Boolean).join('\n\n')
      const promptText = `${answerIn} Summarize the following card and its discussion into a concise 2-3 sentence overview:\n${parts}`
      const res = await sendForAnswerDetailed(promptText)
      if (res.status === 'ok') {
        const comment = await createCardComment(card.id, `🤖 ${t('project.card.ai_summary_heading')}\n${res.text}`)
        setComments((current) => [...(current ?? []), comment])
      } else {
        toast({ title: t('project.card.ai_summarize_failed'), tone: 'danger' })
      }
    } catch {
      toast({ title: t('project.card.ai_summarize_failed'), tone: 'danger' })
    } finally {
      setAiSummarizing(false)
    }
  }

  return { aiSplitting, splitSubtasksWithAi, aiSummarizing, summarizeCardWithAi }
}