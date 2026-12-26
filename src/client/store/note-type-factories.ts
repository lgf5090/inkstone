/**
 * Draft builders for the three special note types (Excalidraw, mindmap, ink).
 *
 * The store calls these instead of reaching into feature modules: everything here depends only
 * on the document helpers and the settings snapshot the caller passes in, so feature code can
 * keep its own import direction and still get the same titles, bodies and folder resolution.
 */
import type { Folder, NoteSummary } from '@shared/types';
import { formatDateStamp } from '@shared/property-formats';
import { createDefaultExcalidrawScene, serializeExcalidrawBody } from '../lib/markdown/excalidraw';
import { createDefaultMindmapDocument, isMindmapDocumentBody, MINDMAP_FILE_EXTENSION, readMindmapDocumentFields, writeMindmapDocumentFields } from '../lib/markdown/mindmap/document';
import { createEmptyInkDocument, uniqueInkTitle } from '../lib/inkpad/document';

export interface ExcalidrawNoteSettings {
    folder: string;
    templateFilePath: string;
    drawingFilenamePrefix: string;
    drawingFilenameDateFormat: string;
    useExcalidrawExtension: boolean;
}

export interface MindmapNoteSettings {
    folder: string;
    templateFilePath: string;
    filenamePrefix: string;
    filenameDateFormat: string;
    useElixirExtension: boolean;
    defaultDirection: Parameters<typeof writeMindmapDocumentFields>[1]['direction'];
    compact: boolean;
}

export interface InkNoteSettings {
    folder: string;
    filenamePrefix: string;
    filenameDateFormat: string;
    useInkExtension: boolean;
}

export interface NoteTypeFactoryContext {
    notes: Record<string, Pick<NoteSummary, 'id' | 'title'> & Partial<Pick<NoteSummary, 'content'>>>;
    contents: Record<string, string | undefined>;
    folders: readonly Pick<Folder, 'id' | 'name'>[];
    untitledMindmap: string;
    now?: Date;
}

export interface NoteTypeDraft {
    title: string;
    content: string;
    folderId: string | null | undefined;
    open: true;
}

function matchFolder(folders: readonly Pick<Folder, 'id' | 'name'>[], wanted: string): string | null {
    const matched = folders.find((folder) => folder.id === wanted || folder.name.toLowerCase() === wanted.toLowerCase());
    return matched?.id ?? null;
}

function templateContent(settingsTemplate: string, context: NoteTypeFactoryContext): string | undefined {
    if (!settingsTemplate) return undefined;
    const template = Object.values(context.notes).find(
        (note) => note.title === settingsTemplate || note.id === settingsTemplate,
    );
    const content = template ? context.contents[template.id] : undefined;
    return content || undefined;
}

function fallbackDate(now: Date): string {
    const pad = (n: number) => String(n).padStart(2, '0');
    return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())} ${pad(now.getHours())}.${pad(now.getMinutes())}.${pad(now.getSeconds())}`;
}

function formattedDate(now: Date, format: string | undefined): string {
    return formatDateStamp(now.getTime(), format || 'YYYY-MM-DD HH.mm.ss', 'en-US') || fallbackDate(now);
}

export function buildExcalidrawNoteDraft(
    settings: ExcalidrawNoteSettings,
    context: NoteTypeFactoryContext,
    folderId?: string | null,
): NoteTypeDraft {
    const initialScene = templateContent(settings.templateFilePath, context) ?? serializeExcalidrawBody(createDefaultExcalidrawScene());
    const dateStr = formattedDate(context.now ?? new Date(), settings.drawingFilenameDateFormat);
    const title = `${settings.drawingFilenamePrefix ?? 'Drawing '}${dateStr}${settings.useExcalidrawExtension ? '.excalidraw' : ''}`;
    let resolvedFolderId: string | null | undefined = folderId ?? undefined;
    if (!resolvedFolderId && settings.folder)
        resolvedFolderId = matchFolder(context.folders, settings.folder);
    return { title, content: initialScene, folderId: resolvedFolderId, open: true };
}

export function buildMindmapNoteDraft(
    settings: MindmapNoteSettings,
    context: NoteTypeFactoryContext,
    folderId?: string | null,
): NoteTypeDraft {
    const template = templateContent(settings.templateFilePath, context);
    let body = template && isMindmapDocumentBody(template)
        ? template
        : createDefaultMindmapDocument(context.untitledMindmap);
    // The settings state a default, the template states its own, and the more specific
    // statement wins: a template drawn one way should not be re-laid-out just because
    // the reader changed what brand-new files look like.
    const stated = readMindmapDocumentFields(body);
    const written = writeMindmapDocumentFields(body, {
        direction: stated.direction === undefined ? settings.defaultDirection : undefined,
        compact: stated.compact === undefined ? settings.compact : undefined,
    });
    if (written !== null)
        body = written;
    const now = context.now ?? new Date();
    const title = `${settings.filenamePrefix ?? 'Mindmap '}${formattedDate(now, settings.filenameDateFormat)}${settings.useElixirExtension ? MINDMAP_FILE_EXTENSION : ''}`;
    let resolvedFolderId = folderId ?? null;
    if (resolvedFolderId === null && settings.folder) {
        // An unresolvable name stays out of the way: a folderId the folder list has never
        // heard of files the note where nothing can reach it again.
        resolvedFolderId = matchFolder(context.folders, settings.folder);
    }
    return { title, content: body, folderId: resolvedFolderId, open: true };
}

export function buildInkNoteDraft(
    settings: InkNoteSettings,
    context: NoteTypeFactoryContext,
    folderId?: string | null,
): NoteTypeDraft {
    const now = context.now ?? new Date();
    const baseTitle = `${settings.filenamePrefix ?? 'Ink '}${formattedDate(now, settings.filenameDateFormat)}${settings.useInkExtension ? '.ink' : ''}`;
    const title = uniqueInkTitle(baseTitle, Object.values(context.notes).map((note) => note.title));
    let resolvedFolderId = folderId ?? null;
    if (resolvedFolderId === null && settings.folder) {
        // An unresolvable name stays out of the way: a folder id the folder list has never
        // heard of files the note where nothing can reach it again.
        resolvedFolderId = matchFolder(context.folders, settings.folder);
    }
    return { title, content: createEmptyInkDocument(), folderId: resolvedFolderId, open: true };
}