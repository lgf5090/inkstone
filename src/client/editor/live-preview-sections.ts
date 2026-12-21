import type { Text } from '@codemirror/state';
import { colonFenceMark } from '../lib/markdown/colon-fence';
import type { FenceBodies } from '../lib/markdown/fence-bodies';
import { renderMarkdownBlocks, type Heading, type MarkdownBlock } from '../lib/markdown/renderer';

export type MarkdownBlockOptions = Parameters<typeof renderMarkdownBlocks>[1];

export interface LiveRenderBlock extends MarkdownBlock {
    fences?: FenceBodies;
}

export interface SectionRenderResult {
    blocks: LiveRenderBlock[];
    headings: Heading[];
    fences: FenceBodies;
}

export interface IncrementalSectionResult extends SectionRenderResult {
    sectionCount: number;
    parsedSections: number;
    reusedSections: number;
}

export interface SectionRange {
    fromLine: number;
    toLine: number;
}

export interface SectionCacheEntry {
    result: SectionRenderResult;
}

const SECTION_MIN_CHARS = 16_000;
const SECTION_MAX_LINES = 200;
const GLOBAL_MARKDOWN = /^(?: {0,3}\[[^\]\n]+\]:)|\[\^|@(?:fig|eq|tbl):/m;

/**
 * Split a document into independently renderable sections anchored on headings and horizontal rules.
 *
 * The ranges are half-open line ranges. Protected lines (front matter, fenced code, colon containers,
 * multi-line Obsidian comments) never become boundaries, so a section slice is always a complete
 * Markdown block group for the common constructs those boundaries keep together.
 */
export function splitMarkdownSections(doc: Text): SectionRange[] {
    const lines: string[] = [];
    for (const line of doc.iterLines()) lines.push(line);
    if (!lines.length) return [{ fromLine: 0, toLine: 1 }];
    const protectedLine = new Uint8Array(lines.length);
    let frontMatter = false;
    let comment = false;
    let fence: { char: string; length: number } | null = null;
    let colonDepth = 0;
    for (let index = 0; index < lines.length; index++) {
        const line = lines[index]!;
        if (index === 0 && /^---\s*$/.test(line)) {
            frontMatter = true;
            protectedLine[index] = 1;
            continue;
        }
        if (frontMatter) {
            protectedLine[index] = 1;
            if (/^(?:---|\.\.\.)\s*$/.test(line)) frontMatter = false;
            continue;
        }
        const startsInComment = comment;
        const commentMarks = line.match(/%%/g)?.length ?? 0;
        if (commentMarks % 2 === 1) comment = !comment;
        if (startsInComment || comment) {
            protectedLine[index] = 1;
            continue;
        }
        if (fence) {
            protectedLine[index] = 1;
            const closing = /^ {0,3}(`{3,}|~{3,})\s*$/.exec(line);
            if (closing && closing[1]![0] === fence.char && closing[1]!.length >= fence.length) fence = null;
            continue;
        }
        const opening = /^ {0,3}(`{3,}|~{3,})/.exec(line);
        if (opening) {
            fence = { char: opening[1]![0]!, length: opening[1]!.length };
            protectedLine[index] = 1;
            continue;
        }
        const mark = colonFenceMark(line);
        if (colonDepth > 0) {
            protectedLine[index] = 1;
            if (mark) {
                if (mark.opens) colonDepth++;
                else colonDepth = Math.max(0, colonDepth - 1);
            }
            continue;
        }
        if (mark) {
            protectedLine[index] = 1;
            if (mark.opens) colonDepth++;
        }
    }
    const hard = new Set<number>();
    const soft = new Set<number>();
    let sawBlank = false;
    for (let index = 0; index < lines.length; index++) {
        if (protectedLine[index]) {
            sawBlank = false;
            continue;
        }
        const line = lines[index]!;
        if (line.trim() === '') {
            sawBlank = true;
            continue;
        }
        if (/^#{1,6}(?:\s|$)/.test(line)) {
            if (index > 0) hard.add(index);
            sawBlank = false;
            continue;
        }
        const nextBlank = index + 1 === lines.length || lines[index + 1]!.trim() === '';
        if (/^(?:-{3,}|\*{3,}|_{3,})$/.test(line) && (sawBlank || index === 0) && nextBlank) {
            let next = index + 1;
            while (next < lines.length && lines[next]!.trim() === '') next++;
            if (next < lines.length) hard.add(next);
            sawBlank = false;
            continue;
        }
        if (sawBlank && isParagraphStart(line)) soft.add(index);
        sawBlank = false;
    }
    const sections: SectionRange[] = [];
    let start = 0;
    let chars = 0;
    let lineCount = 0;
    for (let index = 0; index < lines.length; index++) {
        if (index > start) {
            const hardCut = hard.has(index);
            const softCut = soft.has(index) && (chars >= SECTION_MIN_CHARS || lineCount >= SECTION_MAX_LINES);
            if (hardCut || softCut) {
                sections.push({ fromLine: start, toLine: index });
                start = index;
                chars = 0;
                lineCount = 0;
            }
        }
        chars += lines[index]!.length + 1;
        lineCount++;
    }
    sections.push({ fromLine: start, toLine: lines.length });
    return sections;
}

function isParagraphStart(line: string): boolean {
    if (/^[\s>]/.test(line)) return false;
    if (/^(?:[-*+]|\d+[.)])\s/.test(line)) return false;
    if (/^(?:-{3,}|={3,})$/.test(line)) return false;
    return true;
}

function shiftLineAttributes(html: string, delta: number): string {
    if (!delta) return html;
    return html.replace(/(data-(?:task-)?line=")(\d+)(")/g, (_match, before: string, line: string, after: string) =>
        `${before}${Number(line) + delta}${after}`);
}

function sectionSource(doc: Text, range: SectionRange, totalLines: number): string {
    const from = doc.line(range.fromLine + 1).from;
    const to = range.toLine < totalLines ? doc.line(range.toLine + 1).from : doc.length;
    return doc.sliceString(from, to);
}

/**
 * Render a large document one section at a time and reuse cached section output by exact source.
 *
 * Documents that rely on document-wide markdown features (reference definitions, footnotes or
 * cross-references) return null so the caller falls back to the full parser and keeps their numbering.
 */
export function renderMarkdownSectionsIncremental(
    doc: Text,
    options: MarkdownBlockOptions,
    cache: Map<string, SectionCacheEntry>,
): IncrementalSectionResult | null {
    const totalLines = doc.lines;
    const ranges = splitMarkdownSections(doc);
    const sources = ranges.map((range) => sectionSource(doc, range, totalLines));
    if (sources.some((source) => GLOBAL_MARKDOWN.test(source))) return null;
    const used = new Set<string>();
    const blocks: LiveRenderBlock[] = [];
    const headings: Heading[] = [];
    let parsedSections = 0;
    let reusedSections = 0;
    let fences: FenceBodies | null = null;
    ranges.forEach((range, index) => {
        const source = sources[index]!;
        let entry = cache.get(source);
        if (entry) {
            reusedSections++;
        } else {
            const result = renderMarkdownBlocks(source, options);
            entry = { result };
            cache.set(source, entry);
            parsedSections++;
        }
        used.add(source);
        if (!fences) fences = entry.result.fences;
        for (const block of entry.result.blocks) {
            blocks.push({
                ...block,
                startLine: block.startLine + range.fromLine,
                endLine: block.endLine + range.fromLine,
                html: shiftLineAttributes(block.html, range.fromLine),
                fences: entry.result.fences,
            });
        }
        for (const heading of entry.result.headings) {
            headings.push({ ...heading, line: heading.line + range.fromLine });
        }
    });
    for (const key of cache.keys()) {
        if (!used.has(key)) cache.delete(key);
    }
    return {
        blocks,
        headings,
        fences: fences ?? renderMarkdownBlocks('', options).fences,
        sectionCount: ranges.length,
        parsedSections,
        reusedSections,
    };
}