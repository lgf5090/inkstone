import { useEffect, useState } from 'react';
import { ArrowUpRight, Brain, Link2, Link as LinkIcon, MessageSquareText, MessagesSquare, Sparkles, SquareKanban } from 'lucide-react';
import type { ProjectNoteCardLink } from '@shared/project/model';
import type { AssistantConversation, AssistantMemory } from '@shared/assistant';
import type { Backlink } from '@shared/types';
import { noteData } from "@/features/notes/note-data";
import { Button } from '../../components/primitives';
import { useNotes } from '../../store/notes';
import { t } from "../../lib/i18n";
import { relativeTime } from '../../lib/time';
import { openConversationInChat } from "@/features/chat/start-chat";
import { noteMemories, openAssistantMemories } from "@/features/chat/note-memories";
import { conversationsStartedFrom, conversationsThatWrote } from "@/features/chat/note-threads";
import { fetchNoteProjectCards } from '../../lib/project-note-cards';
import { navigateToAddress } from '../../lib/app-history';

/** How many of a note's threads the panel asks for. The section is a pointer list, not the chat's own library. */
const CONVERSATIONS_SHOWN = 20;

export function BacklinksPanel({ noteId, fill = false }: {
    noteId: string;
    /** In the sidebar tab the panel owns the column, so it grows instead of taking a slice of the editor. */
    fill?: boolean;
}) {
    const [links, setLinks] = useState<Backlink[] | null>(null);
    const [mentions, setMentions] = useState<Backlink[]>([]);
    /** The conversations that wrote this note, which is the half `[[links]]` cannot answer. */
    const [origins, setOrigins] = useState<{ id: string; title: string; updatedAt: number }[]>([]);
    /** The conversations started from this note — the other direction, and the one a reader asks about. */
    const [about, setAbout] = useState<AssistantConversation[] | null>(null);
    const [aboutError, setAboutError] = useState<string | null>(null);
    const [aboutReload, setAboutReload] = useState(0);
    /**
     * The facts the assistant wrote out of this page, and whether that read came back.
     *
     * `null` is "not answered yet" and an empty list is "nothing is remembered here", which is the same
     * distinction the thread list above keeps: a refused read drawn as an empty list would tell the reader
     * their own memory page has nothing about the note, and no request ever established that.
     */
    const [memories, setMemories] = useState<AssistantMemory[] | null>(null);
    const [memoriesError, setMemoriesError] = useState<string | null>(null);
    const [memoriesReload, setMemoriesReload] = useState(0);
    const [loadError, setLoadError] = useState<string | null>(null);
    const [projectCards, setProjectCards] = useState<ProjectNoteCardLink[]>([]);
    const [projectCardsError, setProjectCardsError] = useState(false);
    const [reload, setReload] = useState(0);
    const [linking, setLinking] = useState<string | null>(null);
    const openNote = useNotes((s) => s.openNote);
    const linkMention = useNotes((s) => s.linkMention);
    const rev = useNotes((s) => s.notes[noteId]?.rev ?? 0);
    useEffect(() => {
        setLinks(null);
        // The thread list describes the note being read, so the previous note's rows go with it: a stale
        // row about another page under this one's heading would be a link the reader did not ask for.
        setAbout(null);
        setAboutError(null);
        setMemories(null);
        setMemoriesError(null);
        setProjectCards([]);
        setProjectCardsError(false);
    }, [noteId]);
    // Which threads were started from this note answers from the conversation's own `note_id`, so it follows
    // the note rather than the keystrokes inside it: no debounce and no revision here, and its own retry so a
    // failed read can be asked again without refetching the note's backlinks.
    useEffect(() => {
        const controller = new AbortController();
        let cancelled = false;
        conversationsStartedFrom(noteId, CONVERSATIONS_SHOWN, controller.signal)
            .then((rows) => {
            // Newest first, whatever the list screen's pinned-shortcut order says: this section answers "what
            // have I been talking about here lately", and a pinned thread about something else would lead it.
            if (!cancelled) {
                setAbout(rows.toSorted((a, b) => b.updatedAt - a.updatedAt));
                setAboutError(null);
            }
        })
            .catch((error) => {
            // A refused read says so. Left as an empty list it would tell the reader this note started no
            // conversations, which is a fact the request never established.
            if (!cancelled)
                setAboutError(error instanceof Error ? error.message : String(error));
        });
        return () => {
            cancelled = true;
            controller.abort();
        };
    }, [noteId, aboutReload]);
    // What the assistant took away from this page is read the same way: it names the note rather than the
    // keystrokes inside it, and it retries on its own, because the facts are the assistant's rows and a note
    // being edited does not change them.
    useEffect(() => {
        let cancelled = false;
        noteMemories(noteId)
            .then((rows) => {
            // The read is asked for this page, and the panel still draws only the rows that say so: a row
            // about another note under this one's heading is a fact the reader never asked to be shown. And
            // newest first by the rows' own clock rather than by the order they arrived in, which is the
            // same rule the two thread sections above follow.
            if (!cancelled) {
                setMemories(rows
                    .filter((memory) => memory.noteId === noteId)
                    .sort((left, right) => right.updatedAt - left.updatedAt));
                setMemoriesError(null);
            }
        })
            .catch((error) => {
            if (!cancelled)
                setMemoriesError(error instanceof Error ? error.message : String(error));
        });
        return () => {
            cancelled = true;
        };
    }, [noteId, memoriesReload]);
    useEffect(() => {
        const controller = new AbortController();
        let cancelled = false;
        // Debounced refresh on note revision changes; unrelated sync traffic
        // (cursor) no longer refetches, and stale links stay visible until the
        // fresh payload arrives.
        const timer = window.setTimeout(() => {
            noteData.backlinks(noteId, controller.signal)
                .then((res) => {
                if (!cancelled) {
                    setLinks(res.backlinks);
                    setMentions(res.unlinked ?? []);
                    setLoadError(null);
                }
            })
                .catch((error) => {
                if (!cancelled)
                    setLoadError(error instanceof Error ? error.message : String(error));
            });
            // A second question, asked beside the first: which conversations wrote this note. It is a
            // separate request because the assistant is a separate module — the notes route has no
            // business reading the chat's tables. A failure here leaves the section empty rather than
            // failing the panel: the note's own backlinks are the part the reader came for.
            conversationsThatWrote(noteId, controller.signal)
                .then((rows) => {
                if (!cancelled)
                    setOrigins(rows);
            })
                .catch(() => {
                if (!cancelled)
                    setOrigins([]);
            });
            fetchNoteProjectCards(noteId, controller.signal)
                .then((cards) => { if (!cancelled) { setProjectCards(cards); setProjectCardsError(false); } })
                .catch(() => { if (!cancelled) setProjectCardsError(true); });
        }, 500);
        return () => {
            cancelled = true;
            window.clearTimeout(timer);
            controller.abort();
        };
    }, [noteId, rev, reload]);
    const linkOne = (link: Backlink) => {
        if (linking)
            return;
        setLinking(link.id);
        void linkMention(noteId, link.id)
            .then((outcome) => {
                if (outcome !== 'error')
                    setReload((value) => value + 1);
            })
            .finally(() => setLinking(null));
    };
    const rows = (items: Backlink[], onLink?: (link: Backlink) => void) => (<ul className="p-2">
      {items.map((link) => (<li key={link.id} className="group flex items-center gap-1">
          <button type="button" onClick={() => void openNote(link.id)} className="min-w-0 flex-1 rounded-[var(--r-md)] px-2 py-2 text-left transition-colors hover:bg-[var(--bg-hover)]">
            <div className="flex items-center gap-1.5">
              <span className="min-w-0 truncate text-[length:var(--text-12-5)] font-medium text-[var(--text-primary)]">
                {link.title}
              </span>
              <ArrowUpRight size={11} className="shrink-0 text-[var(--text-quaternary)] opacity-0 transition-opacity group-hover:opacity-100"/>
            </div>
            <p className="truncate-2 mt-0.5 text-[length:var(--text-11-5)] leading-relaxed text-[var(--text-tertiary)]">
              {link.context}
            </p>
          </button>
          {onLink && (
            <button
              type="button"
              onClick={() => onLink(link)}
              disabled={linking !== null}
              title={t("workspace.link_the_mention")}
              aria-label={`${t("workspace.link_the_mention")}: ${link.title}`}
              className="shrink-0 rounded-[var(--r-md)] p-1.5 text-[var(--text-quaternary)] opacity-0 transition-opacity hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] focus-visible:opacity-100 group-hover:opacity-100 pointer-coarse:!opacity-100 disabled:opacity-40"
            >
              <LinkIcon size={13} aria-hidden="true"/>
            </button>
          )}
        </li>))}
    </ul>);
    /**
     * One thread this note is connected to: its title, when it last moved, and the chat it opens.
     *
     * Both conversation sections use it, because both do the same thing on press — hand the thread to the
     * chat app's own entry point, the one a `![[chat:id]]` embed follows, rather than a second copy of the
     * navigation that would drift from the first.
     */
    const conversationRows = (items: { id: string; title: string; updatedAt: number }[]) => (<ul className="p-2">
      {items.map((item) => (<li key={item.id}>
          <button
            type="button"
            onClick={() => openConversationInChat(item.id)}
            className="flex w-full min-w-0 items-baseline justify-between gap-2 rounded-[var(--r-md)] px-2 py-2 text-left transition-colors hover:bg-[var(--bg-hover)]"
          >
            <span className="min-w-0 truncate text-[length:var(--text-12-5)] text-[var(--text-primary)]">{item.title || t("assistant.chat.untitled")}</span>
            <span className="shrink-0 text-[length:var(--text-10-5)] text-[var(--text-quaternary)]">{relativeTime(item.updatedAt)}</span>
          </button>
        </li>))}
    </ul>);

    /**
     * One fact the assistant kept from this page.
     *
     * The row is the memory's own text, because that is the thing the reader is checking, and the door is the
     * assistant's memory page — where a fact can be corrected, superseded or forgotten. Drawing an editor
     * here would put a second copy of that page inside the notebook, and the two would drift.
     */
    const memoryRows = (items: AssistantMemory[]) => (<ul className="p-2">
      {items.map((memory) => (<li key={memory.id}>
          <button
            type="button"
            onClick={openAssistantMemories}
            aria-label={`${t("workspace.open_in_assistant")}: ${memory.content}`}
            className="flex w-full min-w-0 items-baseline justify-between gap-2 rounded-[var(--r-md)] px-2 py-2 text-left transition-colors hover:bg-[var(--bg-hover)]"
          >
            <span className="min-w-0 truncate-2 text-[length:var(--text-12-5)] text-[var(--text-primary)]">{memory.content}</span>
            <span className="shrink-0 text-[length:var(--text-10-5)] text-[var(--text-quaternary)]">{relativeTime(memory.updatedAt)}</span>
          </button>
        </li>))}
    </ul>);

    return (<section className={fill ? 'min-h-0' : 'max-h-[36%] shrink-0 overflow-y-auto border-t border-[var(--border-subtle)] bg-[var(--bg-base)]'}>
      {fill
        ? links && links.length > 0 && (<div className="flex items-center justify-center gap-1.5 px-2 pt-1 pb-1 text-[length:var(--text-10-5)] font-semibold tracking-[0.06em] text-[var(--text-quaternary)]">
            <Link2 size={11} aria-hidden="true"/><span className="tabular">· {links.length}</span>
          </div>)
        : (<div className="sticky top-0 z-10 flex items-center gap-1.5 border-b border-[var(--border-subtle)] bg-[var(--bg-base)] px-3 py-2 text-[length:var(--text-10-5)] font-semibold tracking-[0.06em] text-[var(--text-quaternary)]">
            <Link2 size={11}/>{t("common.backlinks")}{links && links.length > 0 && <span className="tabular">· {links.length}</span>}
          </div>)}

      {loadError ? (<div className="flex items-center justify-between gap-3 px-3 py-4 text-[length:var(--text-12)] text-[var(--text-quaternary)]"><span>{t("workspace.could_not_load_backlinks")}</span><Button size="sm" variant="ghost" onClick={() => setReload((value) => value + 1)}>{t("common.retry")}</Button></div>) : links === null ? (<div className="px-3 py-4 text-[length:var(--text-12)] text-[var(--text-quaternary)]">{t("common.loading")}</div>) : links.length === 0 ? (<div className="px-3 py-4 text-[length:var(--text-12)] leading-relaxed text-[var(--text-quaternary)]">{t("workspace.no_notes_link_here_yet_write")}{' '}
        <code className="rounded bg-[var(--bg-inset)] px-1 py-0.5 font-mono text-[length:var(--text-11)]">{t("workspace.title")}</code>{' '}{t("workspace.will_appear_here")}</div>) : rows(links)}

      {links !== null && mentions.length > 0 && (<>
          <div className="sticky top-0 z-10 flex items-center gap-1.5 border-t border-[var(--border-subtle)] bg-[var(--bg-base)] px-3 py-2 text-[length:var(--text-10-5)] font-semibold tracking-[0.06em] text-[var(--text-quaternary)]">
            <MessageSquareText size={11} aria-hidden="true"/>{t("workspace.mentions_here")}<span className="tabular">· {mentions.length}</span>
          </div>
          {rows(mentions, linkOne)}
        </>)}

      {(projectCards.length > 0 || projectCardsError) && (<>
          <div className="sticky top-0 z-10 flex items-center gap-1.5 border-t border-[var(--border-subtle)] bg-[var(--bg-base)] px-3 py-2 text-[length:var(--text-10-5)] font-semibold tracking-[0.06em] text-[var(--text-quaternary)]">
            <SquareKanban size={11} aria-hidden="true"/>{t("workspace.project_cards")}<span className="tabular">· {projectCards.length}</span>
          </div>
          {projectCardsError
            ? <div className="flex items-center justify-between gap-3 px-3 py-3 text-[length:var(--text-12)] text-[var(--text-quaternary)]"><span>{t("workspace.could_not_load_project_cards")}</span><Button size="sm" variant="ghost" onClick={() => setReload((value) => value + 1)}>{t("common.retry")}</Button></div>
            : <ul className="p-2">{projectCards.map((card) => (<li key={card.cardId}>
                <button type="button" className="flex w-full min-w-0 items-center gap-2 rounded-[var(--r-md)] px-2 py-2 text-left hover:bg-[var(--bg-hover)]" onClick={() => navigateToAddress(`/project/boards/${card.boardId}`, `card=${encodeURIComponent(card.cardId)}`)}>
                  <SquareKanban size={12} aria-hidden="true" className="shrink-0 text-[var(--text-quaternary)]"/>
                  <span className="min-w-0 flex-1 truncate text-[length:var(--text-12-5)] text-[var(--text-primary)]">{card.title || t("project.board.untitled_card")}</span>
                  <span className="max-w-32 truncate text-[length:var(--text-10-5)] text-[var(--text-quaternary)]">{card.boardTitle}</span>
                </button>
              </li>))}</ul>}
        </>)}

      {origins.length > 0 && (<>
          <div className="sticky top-0 z-10 flex items-center gap-1.5 border-t border-[var(--border-subtle)] bg-[var(--bg-base)] px-3 py-2 text-[length:var(--text-10-5)] font-semibold tracking-[0.06em] text-[var(--text-quaternary)]">
            <Sparkles size={11} aria-hidden="true"/>{t("workspace.from_conversations")}<span className="tabular">· {origins.length}</span>
          </div>
          {conversationRows(origins)}
        </>)}

      {/* The threads started from this note — the direction the reader asks from the page itself, and the
          one `[[links]]` and the write log both leave unanswered. A refused read says so below rather than
          drawing an empty list, because an empty list is a claim about this note that the request never
          established. The row is mirrored here rather than imported from `features/chat`: this file already
          prints its own failure row for the note's backlinks, and the shared one is that app's settings
          screen kit, not a boundary it publishes. */}
      {aboutError !== null && (<div className="flex items-center justify-between gap-3 border-t border-[var(--border-subtle)] px-3 py-4 text-[length:var(--text-12)] text-[var(--text-quaternary)]">
          <span>{t("workspace.could_not_load_conversations")}</span><Button size="sm" variant="ghost" onClick={() => setAboutReload((value) => value + 1)}>{t("common.retry")}</Button>
        </div>)}

      {about !== null && about.length > 0 && aboutError === null && (<>
          <div className="sticky top-0 z-10 flex items-center gap-1.5 border-t border-[var(--border-subtle)] bg-[var(--bg-base)] px-3 py-2 text-[length:var(--text-10-5)] font-semibold tracking-[0.06em] text-[var(--text-quaternary)]">
            <MessagesSquare size={11} aria-hidden="true"/>{t("workspace.conversations_about")}<span className="tabular">· {about.length}</span>
          </div>
          {conversationRows(about)}
        </>)}

      {/* What the assistant remembered from this page: the third thing a note can be asked about, and the one
          whose row has been stored since the day it was written. A refusal is drawn as a refusal, never as an
          empty list, because an empty list is a statement about the reader's own memory that no answer gave. */}
      {memoriesError !== null && (<div className="flex items-center justify-between gap-3 border-t border-[var(--border-subtle)] px-3 py-4 text-[length:var(--text-12)] text-[var(--text-quaternary)]">
          <span>{t("workspace.could_not_load_memories")}</span><Button size="sm" variant="ghost" onClick={() => setMemoriesReload((value) => value + 1)}>{t("common.retry")}</Button>
        </div>)}

      {memories !== null && memories.length > 0 && memoriesError === null && (<>
          <div className="sticky top-0 z-10 flex items-center gap-1.5 border-t border-[var(--border-subtle)] bg-[var(--bg-base)] px-3 py-2 text-[length:var(--text-10-5)] font-semibold tracking-[0.06em] text-[var(--text-quaternary)]">
            <Brain size={11} aria-hidden="true"/>{t("workspace.memories_about")}<span className="tabular">· {memories.length}</span>
          </div>
          {memoryRows(memories)}
        </>)}
    </section>);
}
